// The tests of the content rules (rule 4). The rules check each change by the
// version of the rules that the change carries.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  GROUP_COLOURS,
  HOME_KIND,
  PLAN_EMPTY,
  PLAN_KEYS,
  PLAN_NONE,
  RULES_VERSION,
  contentProblem,
  effects,
  emiInterest,
  foldHoldings,
  headEffects,
  heldEffects,
  type Context,
  type Existing,
} from '../src/content.ts';
import * as wire from '../src/wire.ts';
import type {Fields} from '../src/wire.ts';
import {GROUPS as COLOUR_NAMES} from '../src/ui/colours.ts';

const WS = '00'.repeat(16);
const ID = '11'.repeat(16);
const none = {exists: false, deleted: false};
const there = {exists: true, deleted: false};
// An empty workspace, for the rules that do not look at more than the change.
const NO_CONTEXT: Context = {
  /**
   * Find no account.
   *
   * @returns null.
   */
  account: () => null,
  /**
   * Give 0 for what the live entries of an account add.
   *
   * @returns 0.
   */
  moved: () => 0,
  /**
   * Find no first entry for an account.
   *
   * @returns null.
   */
  firstEntry: () => null,
  /**
   * Find that the user is not a member.
   *
   * @returns false.
   */
  isMember: () => false,
  /**
   * Find no live entry.
   *
   * @returns null.
   */
  entry: () => null,
  /**
   * Find no account of a member.
   *
   * @returns null.
   */
  member: () => null,
  /**
   * Find no current members.
   *
   * @returns An empty list.
   */
  members: () => [],
  /**
   * Find no record of the workspace.
   *
   * @returns null.
   */
  workspace: () => null,
  /**
   * Find no group.
   *
   * @returns null.
   */
  group: () => null,
  /**
   * Find no budget head.
   *
   * @returns null.
   */
  head: () => null,
  /**
   * Find that no live entry names the budget head.
   *
   * @returns false.
   */
  headUsed: () => false,
  /**
   * Find that the group has no live budget heads.
   *
   * @returns false.
   */
  groupHasHeads: () => false,
  /**
   * Find that the leftover of the month does not have its account.
   *
   * @returns false.
   */
  leftover: () => false,
  /**
   * Find no Home head.
   *
   * @returns null.
   */
  homeHead: () => null,
  /**
   * Find that the share of the month is not written.
   *
   * @returns false.
   */
  share: () => false,
  /**
   * Find no live starting amount for the head and the account.
   *
   * @returns false.
   */
  held: () => false,
  /**
   * Find that the account does not hold or is not owed an amount for a head.
   *
   * @returns false.
   */
  holds: () => false,
  /**
   * Find that no live transfer or starting amount names the head.
   *
   * @returns false.
   */
  headNamed: () => false,
  /**
   * Find no live EMI for the loan on the day.
   *
   * @returns null.
   */
  emiFor: () => null,
  /**
   * Find no record of an import.
   *
   * @returns null.
   */
  importRec: () => null,
  /**
   * Find no record of how the app reads the files of the account.
   *
   * @returns null.
   */
  columnsFor: () => null,
  author: null,
  /**
   * Find that the user is not an earner.
   *
   * @returns false.
   */
  isEarner: () => false,
  /**
   * Find that no live settle entry names the transfer.
   *
   * @returns false.
   */
  settles: () => false,
  /**
   * Let the role of each member add each type.
   *
   * @returns true.
   */
  may: () => true,
  /**
   * Find no rule that repeats.
   *
   * @returns null.
   */
  rule: () => null,
  /**
   * Find no occurrence that waits for a yes.
   *
   * @returns null.
   */
  due: () => null,
  /**
   * Give the same ID for each occurrence.
   *
   * @returns 16 zero bytes.
   */
  occurrenceId: () => new Uint8Array(16),
  /**
   * Make the ID of the statement of a card from the card and the date.
   *
   * The first byte is the first byte of the card ID. The second byte is the
   * month of the date. The other bytes are 0.
   *
   * @param a - The ID of the card account.
   * @param d - The date of the statement.
   * @returns The ID.
   */
  statementId: (a: Uint8Array, d: string) =>
    Uint8Array.from({length: 16}, (slot, i) =>
      i === 0 ? a[0] : i === 1 ? +d.slice(5, 7) : 0
    ),
  /**
   * Make the ID of the plan of a budget head in a draft from the two IDs.
   *
   * The first byte is the first byte of the draft ID. The second byte is the
   * first byte of the head ID. The other bytes are 0.
   *
   * @param d - The ID of the draft.
   * @param h - The ID of the head.
   * @returns The ID.
   */
  draftHeadId: (d: Uint8Array, h: Uint8Array) =>
    Uint8Array.from({length: 16}, (slot, i) =>
      i === 0 ? d[0] : i === 1 ? h[0] : 0
    ),
};
/**
 * Check a change with the content rules, in an empty workspace.
 *
 * @param type - The type of the item.
 * @param action - The action of the change.
 * @param payload - The fields of the change.
 * @param existing - The item as the change finds it.
 * @param rules - The version of the rules.
 * @returns The code of the problem, or null if there is no problem.
 */
const check = (
  type: string,
  action: string,
  payload: Fields,
  existing: Existing = none,
  rules = RULES_VERSION
) =>
  contentProblem(
    WS,
    type,
    type === 'workspace' ? WS : ID,
    action,
    payload,
    existing,
    rules,
    NO_CONTEXT
  );

const account: Fields = {
  name: 'Joint savings',
  type: 'savings',
  currency: 'INR',
  minor: 2,
  opening: 12000000,
  opened: '2026-12-01',
};

test('an account: created with every required field, under version 2', () => {
  assert.equal(check('account', 'create', account), null);
  assert.equal(
    check('account', 'create', {
      ...account,
      type: 'own',
      own_type: 'Gold',
      owed: false,
      closed: false,
    }),
    null
  );
  assert.equal(
    check('account', 'create', {...account, opening: -1240000}),
    null,
    'owed, signed as held'
  );
  for (const name of Object.keys(account)) {
    const {[name]: _, ...rest} = account;
    assert.equal(check('account', 'create', rest), 'missing_field', name);
  }
});

test("an account's fields are checked", () => {
  const bad: Array<[string, Fields[string]]> = [
    ['name', ''],
    ['name', 'x'.repeat(61)],
    ['type', 'loan'],
    ['type', 'Savings'],
    ['currency', 'inr'],
    ['currency', 'RUPEE'],
    ['minor', 4],
    ['minor', -1],
    ['minor', 1.5],
    ['opening', 2 ** 53],
    ['opening', '100'],
    ['opened', '2026-02-30'],
    ['opened', '1-12-2026'],
    ['closed', 1],
    ['owed', 'yes'],
    ['own_type', 'y'.repeat(31)],
    ['nickname', 'x'],
  ];
  for (const [name, value] of bad)
    assert.equal(
      check('account', 'create', {...account, [name]: value}),
      'bad_field',
      `${name}: ${JSON.stringify(value)}`
    );
  assert.equal(
    check('account', 'create', {...account, name: 'बचत 🙂'.repeat(12)}),
    null,
    '60 code points, any script'
  );
  assert.equal(
    check('account', 'create', {...account, name: 'बचत 🙂'.repeat(12) + '!'}),
    'bad_field',
    '61 code points'
  );
});

test("an account's currency and decimal places never change", () => {
  assert.equal(
    check(
      'account',
      'update',
      {name: 'Savings', opening: 0, opened: '2026-12-02', closed: true},
      there
    ),
    null
  );
  assert.equal(
    check('account', 'update', {currency: 'USD'}, there),
    'fixed_field'
  );
  assert.equal(check('account', 'update', {minor: 0}, there), 'fixed_field');
});

test('an empty account can be deleted, under version 2', () => {
  assert.equal(check('account', 'delete', {}, there), null);
  assert.equal(check('account', 'delete', {}, none), 'no_such_entity');
});

test('a change carrying version 1 knows no accounts and no main currency, whatever this app knows', () => {
  assert.equal(
    check('account', 'create', account, none, 1),
    'unknown_entity_type'
  );
  assert.equal(
    check('workspace', 'update', {currency: 'INR'}, there, 1),
    'bad_field'
  );
  assert.equal(check('workspace', 'update', {currency: 'INR'}, there, 2), null);
  assert.equal(check('workspace', 'create', {name: 'Home'}, none, 1), null);
  assert.equal(
    check('workspace', 'create', {name: 'Home'}, none, 2),
    null,
    'the main currency is optional'
  );
  assert.equal(
    check('workspace', 'create', {currency: 'INR'}, none, 2),
    null,
    "a personal workspace's record: no name"
  );
  assert.equal(
    check('workspace', 'create', {currency: 'INR'}, none, 1),
    'bad_field',
    'version 1 knows no currency'
  );
  assert.equal(
    check('workspace', 'create', {}, none, 1),
    'missing_field',
    'version 1 needs the name'
  );
});

test('an account closes only at a zero balance, and stays at zero while closed', () => {
  const open = {...there, fields: {...account, opening: 0}};
  const nonZero = {...there, fields: account};
  const closed = {...there, fields: {...account, opening: 0, closed: true}};
  assert.equal(check('account', 'update', {closed: true}, open), null);
  assert.equal(check('account', 'update', {closed: true}, nonZero), 'not_zero');
  assert.equal(
    check('account', 'update', {closed: true, opening: 0}, nonZero),
    null,
    'zeroed and closed in one change'
  );
  assert.equal(
    check('account', 'update', {opening: 500}, closed),
    'not_zero',
    'no money into a closed account'
  );
  assert.equal(check('account', 'update', {name: 'Old savings'}, closed), null);
  assert.equal(
    check('account', 'update', {closed: false, opening: 500}, closed),
    null,
    'reopened first'
  );
  assert.equal(
    check('account', 'create', {...account, closed: true}),
    'not_zero'
  );
});

test('a deleted account takes no more changes, and your own type needs its name', () => {
  const gone = {exists: true, deleted: true, fields: account};
  assert.equal(
    check('account', 'update', {name: 'Back?'}, gone),
    'no_such_entity'
  );
  assert.equal(check('account', 'delete', {}, gone), 'no_such_entity');
  assert.equal(
    check('account', 'create', {...account, type: 'own'}),
    'missing_field'
  );
  assert.equal(
    check('account', 'update', {type: 'own'}, {...there, fields: account}),
    'missing_field'
  );
  assert.equal(
    check(
      'account',
      'update',
      {type: 'own'},
      {...there, fields: {...account, own_type: 'Gold'}}
    ),
    null,
    'named in an earlier change'
  );
});

// --- version 3: transfers and income ---
// The rules check each change against the accounts as the change finds them.

/**
 * Make an ID that is 16 bytes of one value.
 *
 * @param n - The value of each byte.
 * @returns The ID.
 */
const acct = (n: number) => new Uint8Array(16).fill(n);
const [SAV, CASH, TRAVEL, OLD, GONE, ME, LEFT] = [1, 2, 3, 4, 5, 6, 7].map(
  acct
);
const ACCOUNTS = new Map<number, {fields: Fields; deleted: boolean}>([
  [1, {fields: account, deleted: false}],
  [
    2,
    {fields: {...account, name: 'Cash in hand', type: 'cash'}, deleted: false},
  ],
  [
    3,
    {
      fields: {...account, name: 'Travel card', currency: 'USD'},
      deleted: false,
    },
  ],
  [
    4,
    {
      fields: {...account, name: 'Old savings', opening: 0, closed: true},
      deleted: false,
    },
  ],
  [5, {fields: account, deleted: true}],
  [
    24,
    {
      fields: {...account, name: 'Home card', type: 'card', opening: 0},
      deleted: false,
    },
  ],
  [
    40,
    {
      fields: {
        ...account,
        name: 'Credit card',
        type: 'card',
        opening: 0,
        statement_day: 15,
        due_day: 5,
      },
      deleted: false,
    },
  ],
  [
    25,
    {
      fields: {
        ...account,
        name: 'Car loan',
        type: 'loan_taken',
        opening: -60000000,
        principal: 60000000,
        first_emi: '2026-01-05',
        terms: [
          {
            from: 1,
            rate: 90000,
            rate_per: 'y',
            every: 1,
            every_unit: 'm',
            split: 'p',
            emi: 1245501,
            emis: 60,
          },
        ],
      },
      deleted: false,
    },
  ],
  [
    26,
    {
      fields: {
        ...account,
        name: 'Cousin',
        type: 'loan_given',
        opening: 6000000,
        lent_to: 'Cousin',
        principal: 6000000,
        first_emi: '2026-01-10',
        terms: [
          {
            from: 1,
            rate: 90000,
            rate_per: 'y',
            every: 1,
            every_unit: 'm',
            split: 'p',
            emi: 1245501,
            emis: 60,
          },
        ],
      },
      deleted: false,
    },
  ],
  [
    27,
    {
      fields: {
        ...account,
        name: 'Bike loan',
        type: 'loan_taken',
        opening: -20000000,
        principal: 20000000,
        terms: [],
      },
      deleted: false,
    },
  ],
  [
    29,
    {
      fields: {
        ...account,
        name: 'Overdraft',
        type: 'own',
        own_type: 'Overdraft',
        owed: true,
        opening: 0,
      },
      deleted: false,
    },
  ],
  [
    43,
    {
      fields: {
        ...account,
        name: 'Dollar wallet',
        type: 'wallet',
        currency: 'USD',
      },
      deleted: false,
    },
  ],
  [
    28,
    {
      fields: {
        ...account,
        name: 'Friend abroad',
        type: 'loan_given',
        currency: 'USD',
        opening: 500000,
        principal: 500000,
        first_emi: '2026-01-10',
        terms: [
          {
            from: 1,
            rate: 90000,
            rate_per: 'y',
            every: 1,
            every_unit: 'm',
            split: 'p',
            emi: 1245501,
            emis: 60,
          },
        ],
      },
      deleted: false,
    },
  ],
]);
/**
 * Make a context with the records that these tests know.
 *
 * @param entries - The entries that are already on the books, as [account,
 *   amount, date].
 * @param ws - The record of the workspace.
 * @returns The context.
 */
function ctx(
  entries: Array<[Uint8Array, number, string]> = [],
  ws: Fields | null = HOME
): Context {
  /**
   * Find the entries of an account.
   *
   * @param a - The ID of the account.
   * @returns The entries.
   */
  const on = (a: Uint8Array) => entries.filter(([x]) => x[0] === a[0]);
  return {
    account: id => ACCOUNTS.get(id[0]) ?? null,
    moved: a => on(a).reduce((s, [, n]) => s + n, 0),
    firstEntry: a =>
      on(a)
        .map(([, , d]) => d)
        .toSorted()[0] ?? null,
    isMember: u => u[0] === ME[0] || u[0] === PARTNER[0],
    entry: id => ENTRIES.get(id[0]) ?? null,
    member: id => MEMBERS.get(id[0]) ?? null,
    members: () => [ME, PARTNER],
    workspace: () => ws,
    group: id => GROUPS.get(id[0]) ?? null,
    head: id => HEADS.get(id[0]) ?? null,
    headUsed: id => id[0] === USED[0],
    groupHasHeads: id => id[0] === FOOD[0],
    leftover: month => month === '2026-11-01',
    homeHead: (household, currency) =>
      household[0] === 30 && currency === 'INR' ? acct(54) : null,
    share: (head, month) => head[0] === 54 && month === '2026-11-01',
    held: () => false,
    holds: () => false,
    headNamed: () => false,
    emiFor: (loan, due) =>
      loan[0] === 25 && due === '2026-11-05' ? acct(60) : null,
    importRec: id => IMPORTS.get(id[0]) ?? null,
    columnsFor: a => (a[0] === 24 ? acct(71) : null),
    author: null,
    isEarner: () => false,
    settles: () => false,
    may: () => true,
    rule: () => null,
    due: () => null,
    statementId: (a: Uint8Array, d: string) =>
      Uint8Array.from({length: 16}, (slot, i) =>
        i === 0 ? a[0] : i === 1 ? +d.slice(5, 7) : 0
      ),
    draftHeadId: (d: Uint8Array, h: Uint8Array) =>
      Uint8Array.from({length: 16}, (slot, i) =>
        i === 0 ? d[0] : i === 1 ? h[0] : 0
      ),
    occurrenceId: (r: Uint8Array, d: string, t: string) =>
      Uint8Array.from({length: 16}, (slot, i) =>
        i === 0
          ? r[0]
          : i === 1
            ? +d.slice(8, 10)
            : i === 2
              ? t === 'due'
                ? 1
                : 0
              : 0
      ),
  };
}
// The live entries by ID: a transfer from savings to cash (8), income into
// savings (9), and a correction to cash (10).
const ENTRIES = new Map<number, {type: string; fields: Fields}>([
  [
    8,
    {
      type: 'transfer',
      fields: {from: acct(1), to: acct(2), amount: 150000, date: '2026-12-13'},
    },
  ],
  [
    9,
    {
      type: 'income',
      fields: {
        account: acct(1),
        amount: 31200,
        kind: 'interest',
        whose: acct(6),
        date: '2026-12-11',
      },
    },
  ],
  [
    10,
    {
      type: 'correction',
      fields: {account: acct(2), amount: 4000, date: '2026-12-12'},
    },
  ],
  [
    13,
    {
      type: 'spend',
      fields: {
        account: acct(1),
        head: acct(50),
        amount: 125000,
        date: '2026-12-13',
      },
    },
  ],
]);
/**
 * Check a change with the content rules, in a context.
 *
 * @param type - The type of the item.
 * @param action - The action of the change.
 * @param payload - The fields of the change.
 * @param existing - The item as the change finds it.
 * @param c - The context.
 * @param rules - The version of the rules.
 * @param entity - The ID of the item, in hex.
 * @returns The code of the problem, or null if there is no problem.
 */
const v3 = (
  type: string,
  action: string,
  payload: Fields,
  existing: Existing = none,
  c = ctx(),
  rules = RULES_VERSION,
  entity = ID
) => contentProblem(WS, type, entity, action, payload, existing, rules, c);
const SAV_HEX = '01'.repeat(16);

const transfer: Fields = {
  from: SAV,
  to: CASH,
  amount: 150000,
  date: '2026-12-13',
  note: 'For the week',
};
const income: Fields = {
  account: SAV,
  amount: 8500000,
  kind: 'salary',
  whose: ME,
  date: '2026-12-09',
};

test('a transfer: between two open accounts, from their starting day, one amount for one currency', () => {
  assert.equal(v3('transfer', 'create', transfer), null);
  assert.equal(
    v3('transfer', 'create', {...transfer, note: ''}),
    null,
    'a note can be empty'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, note: 'वेतन 🙂'.repeat(28) + 'ab'}),
    null,
    '200 code points, any script'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, note: 'x'.repeat(201)}),
    'bad_field'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, to: SAV}),
    'same_account'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, amount_to: 150000}),
    'bad_field',
    'nothing is converted'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, to: TRAVEL}),
    'missing_field',
    'two currencies: both amounts'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, to: TRAVEL, amount_to: 20000}),
    null
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, date: '2026-11-30'}),
    'before_start'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, date: '2026-12-01'}),
    null,
    'the starting day itself counts'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, to: OLD}),
    'account_closed'
  );
  assert.equal(v3('transfer', 'create', {...transfer, to: GONE}), 'no_account');
  assert.equal(
    v3('transfer', 'create', {...transfer, to: acct(9)}),
    'no_account'
  );
  for (const [name, value] of [
    ['amount', 0],
    ['amount', -5],
    ['amount', 1.5],
    ['from', new Uint8Array(15)],
    ['date', '13 Dec'],
    ['fee', 1],
  ] as const) {
    assert.equal(
      v3('transfer', 'create', {...transfer, [name]: value}),
      'bad_field',
      `${name}: ${JSON.stringify(value)}`
    );
  }
  for (const name of ['from', 'to', 'amount', 'date']) {
    const {[name]: _, ...rest} = transfer;
    assert.equal(v3('transfer', 'create', rest), 'missing_field', name);
  }
});

test('a change carrying version 2 knows no transfers or income', () => {
  assert.equal(
    v3('transfer', 'create', transfer, none, ctx(), 2),
    'unknown_entity_type'
  );
  assert.equal(
    v3('income', 'create', income, none, ctx(), 2),
    'unknown_entity_type'
  );
});

test("an entry is checked as the change leaves it, and an entry on a closed account can't change", () => {
  const existing = {...there, fields: transfer};
  assert.equal(v3('transfer', 'update', {note: 'Groceries'}, existing), null);
  assert.equal(
    v3('transfer', 'update', {to: TRAVEL}, existing),
    'missing_field',
    'moved to another currency: a second amount'
  );
  assert.equal(
    v3('transfer', 'update', {to: TRAVEL, amount_to: 20000}, existing),
    null
  );
  const twoCurrencies = {
    ...there,
    fields: {...transfer, to: TRAVEL, amount_to: 20000},
  };
  assert.equal(
    v3('transfer', 'update', {to: CASH}, twoCurrencies),
    'bad_field',
    'back to one currency, the second amount must go'
  );
  assert.equal(
    v3('transfer', 'update', {to: CASH, amount_to: 0}, twoCurrencies),
    null
  );
  const onClosed = {...there, fields: {...transfer, to: OLD}};
  assert.equal(
    v3('transfer', 'update', {note: 'x'}, onClosed),
    'account_closed'
  );
  assert.equal(
    v3('transfer', 'update', {to: CASH}, onClosed),
    'account_closed',
    'not even moving it off'
  );
  assert.equal(v3('transfer', 'delete', {}, onClosed), 'account_closed');
  assert.equal(v3('transfer', 'delete', {}, existing), null);
  assert.equal(v3('transfer', 'delete', {}, none), 'no_such_entity');
});

test("income: into an open account, whose is a member when it's set", () => {
  assert.equal(v3('income', 'create', income), null);
  assert.equal(v3('income', 'create', {...income, whose: LEFT}), 'not_member');
  assert.equal(v3('income', 'create', {...income, kind: 'bonus'}), 'bad_field');
  assert.equal(
    v3('income', 'create', {...income, account: OLD}),
    'account_closed'
  );
  const theirs = {...there, fields: {...income, whose: LEFT}};
  assert.equal(
    v3('income', 'update', {amount: 9000000}, theirs),
    null,
    'a member who has since left keeps their income'
  );
  assert.equal(
    v3('income', 'update', {whose: LEFT}, theirs),
    'not_member',
    "but can't be named again"
  );
});

test('account rules that depend on entries hold whatever version a change carries', () => {
  const entries = ctx([
    [SAV, -150000, '2026-12-13'],
    [SAV, 150000, '2026-12-14'],
  ]);
  const sav = {...there, fields: account};
  for (const rules of [2, 3]) {
    assert.equal(
      v3('account', 'delete', {}, sav, entries, rules, SAV_HEX),
      'has_entries',
      `version ${rules}`
    );
    assert.equal(
      v3('account', 'delete', {}, sav, ctx(), rules, SAV_HEX),
      null,
      `no entries, version ${rules}`
    );
    assert.equal(
      v3(
        'account',
        'update',
        {opened: '2026-12-14'},
        sav,
        entries,
        rules,
        SAV_HEX
      ),
      'has_entries',
      `starting day past an entry, version ${rules}`
    );
    assert.equal(
      v3(
        'account',
        'update',
        {opened: '2026-12-13'},
        sav,
        entries,
        rules,
        SAV_HEX
      ),
      null,
      `on the first entry's day, version ${rules}`
    );
    const zeroStart = {...there, fields: {...account, opening: 0}};
    assert.equal(
      v3(
        'account',
        'update',
        {closed: true},
        zeroStart,
        ctx([[SAV, 5000, '2026-12-13']]),
        rules,
        SAV_HEX
      ),
      'not_zero',
      `the whole balance, version ${rules}`
    );
    assert.equal(
      v3(
        'account',
        'update',
        {closed: true},
        {...there, fields: {...account, opening: 150000}},
        ctx([[SAV, -150000, '2026-12-13']]),
        rules,
        SAV_HEX
      ),
      null,
      `moved out to zero, version ${rules}`
    );
  }
});

test('what an entry adds to each account', () => {
  assert.deepEqual(effects('transfer', transfer), [
    [SAV, -150000],
    [CASH, 150000],
  ]);
  assert.deepEqual(
    effects('transfer', {...transfer, to: TRAVEL, amount_to: 20000}),
    [
      [SAV, -150000],
      [TRAVEL, 20000],
    ]
  );
  assert.deepEqual(effects('transfer', {...transfer, amount_to: 0}), [
    [SAV, -150000],
    [CASH, 150000],
  ]);
  assert.deepEqual(effects('income', income), [[SAV, 8500000]]);
  assert.deepEqual(effects('account', account), []);
});

// --- version 4: corrections and reconciles ---

const correction: Fields = {account: CASH, amount: 4000, date: '2026-12-12'};

test('a correction: more or less money on an open account, from its starting day, never changed', () => {
  assert.equal(v3('correction', 'create', correction), null);
  assert.equal(
    v3('correction', 'create', {
      ...correction,
      amount: -4000,
      note: "Couldn't find it",
    }),
    null,
    'less money'
  );
  assert.equal(
    v3('correction', 'create', {...correction, amount: 0}),
    'bad_field'
  );
  assert.equal(
    v3('correction', 'create', {...correction, account: OLD}),
    'account_closed'
  );
  assert.equal(
    v3('correction', 'create', {...correction, date: '2026-11-30'}),
    'before_start'
  );
  assert.equal(
    v3('correction', 'create', correction, none, ctx(), 3),
    'unknown_entity_type',
    'version 3 knows none'
  );
  const there3 = {...there, fields: correction};
  assert.equal(
    v3('correction', 'update', {amount: 5000}, there3),
    'fixed_field',
    'delete it and reconcile again'
  );
  assert.equal(v3('correction', 'delete', {}, there3), null);
  assert.deepEqual(effects('correction', {...correction, amount: -4000}), [
    [CASH, -4000],
  ]);
});

test('a reconcile: an open account, the entries it ticked on that account, kept as it is', () => {
  const reconcile: Fields = {
    account: SAV,
    date: '2026-12-12',
    balance: 12031200,
    ticked: [acct(9)],
  };
  assert.equal(v3('reconcile', 'create', reconcile), null);
  assert.equal(
    v3('reconcile', 'create', {...reconcile, ticked: []}),
    null,
    'nothing to tick'
  );
  assert.equal(
    v3('reconcile', 'create', {...reconcile, ticked: [acct(9), acct(8)]}),
    null,
    'a transfer out of it counts'
  );
  assert.equal(
    v3('reconcile', 'create', {...reconcile, ticked: [acct(10)]}),
    'bad_tick',
    'a correction on another account'
  );
  assert.equal(
    v3('reconcile', 'create', {...reconcile, ticked: [acct(11)]}),
    'bad_tick',
    'no such entry'
  );
  assert.equal(
    v3('reconcile', 'create', {...reconcile, ticked: ['x']}),
    'bad_field'
  );
  assert.equal(
    v3('reconcile', 'create', {...reconcile, account: OLD}),
    'account_closed'
  );
  assert.equal(
    v3('reconcile', 'create', {...reconcile, date: '2026-11-01'}),
    'before_start'
  );
  assert.equal(
    v3('reconcile', 'create', reconcile, none, ctx(), 3),
    'unknown_entity_type'
  );
  const kept = {...there, fields: reconcile};
  assert.equal(v3('reconcile', 'update', {balance: 1}, kept), 'fixed_field');
  assert.equal(v3('reconcile', 'delete', {}, kept), 'not_deletable');
});

test('an account whose only entry is a correction still has entries', () => {
  const cash = {
    ...there,
    fields: {...account, name: 'Cash in hand', opening: 0},
  };
  assert.equal(
    v3(
      'account',
      'delete',
      {},
      cash,
      ctx([[CASH, 4000, '2026-12-12']]),
      RULES_VERSION,
      '02'.repeat(16)
    ),
    'has_entries'
  );
});

// --- loans (version 5) ---

const segment: Fields = {
  from: 1,
  rate: 90000,
  rate_per: 'y',
  every: 1,
  every_unit: 'm',
  split: 'p',
  emi: 1245501,
  emis: 60,
};
const loan: Fields = {
  ...account,
  name: 'Car loan',
  type: 'loan_taken',
  opening: -60000000,
  principal: 60000000,
  first_emi: '2026-01-05',
  terms: [segment],
};
/**
 * Copy fields without some of them.
 *
 * @param f - The fields.
 * @param names - The names of the fields that the copy does not include.
 * @returns The copy.
 */
const without = (f: Fields, ...names: string[]) =>
  Object.fromEntries(Object.entries(f).filter(([k]) => !names.includes(k)));

test("a loan: version 5's account types, with their terms", () => {
  assert.equal(check('account', 'create', loan), null);
  assert.equal(
    check('account', 'create', {
      ...loan,
      type: 'loan_given',
      lent_to: 'Friend',
      opening: 4000000,
      principal: 4000000,
      terms: [],
    }),
    null,
    'no schedule'
  );
  assert.equal(
    check(
      'account',
      'create',
      without({...loan, type: 'loan_given'}, 'first_emi', 'terms')
    ),
    null,
    'no terms at all'
  );
  assert.equal(
    check('account', 'create', {
      ...loan,
      terms: [{...segment, split: 'c', period_rate: 7207323316}],
    }),
    null,
    'compounded'
  );
  assert.equal(
    check('account', 'create', {
      ...loan,
      terms: [segment, {...segment, from: 58, rate: 87500, emis: 183}],
    }),
    null,
    'changed from the 58th'
  );
  assert.equal(
    check('account', 'create', {
      ...loan,
      emi_base: 2500000,
      emi_base_on: '2027-01-01',
    }),
    null,
    'EMIs worked out from what was left'
  );
  assert.equal(
    check('account', 'create', {...loan, emi_base: 2500000}),
    'missing_field',
    'the amount needs its day'
  );
  assert.equal(
    check('account', 'create', {...loan, emi_base_on: '2027-01-01'}),
    'missing_field'
  );
  assert.equal(
    check('account', 'create', without(loan, 'principal')),
    'missing_field'
  );
  assert.equal(
    check('account', 'create', without(loan, 'first_emi')),
    'missing_field',
    "terms need the first EMI's day"
  );
});

test('a change carrying version 4 knows no loans', () => {
  assert.equal(
    check('account', 'create', {...account, type: 'loan_taken'}, none, 4),
    'bad_field'
  );
  assert.equal(check('account', 'create', loan, none, 4), 'bad_field');
  assert.equal(
    check('account', 'update', {principal: 1}, {...there, fields: account}, 4),
    'bad_field'
  );
  assert.equal(
    check('account', 'update', {emi_base: 1}, {...there, fields: loan}, 4),
    'bad_field'
  );
});

test("a loan's fields are checked", () => {
  const bad: Fields[] = [
    {lent_to: 'Friend'}, // Only on a loan given.
    {principal: 0},
    {emi_base: 0, emi_base_on: '2027-01-01'},
    {emi_base: 1, emi_base_on: '2027-02-30'},
    {first_emi: '2026-02-30'},
    {terms: {}},
    {terms: [[1]]},
    {terms: [{...segment, from: 2}]},
    {terms: [segment, {...segment, from: 1}]},
    {terms: [segment, {...segment, from: 61}]},
    {terms: [{...segment, extra: 1}]},
    {terms: [without(segment, 'emis')]},
    {terms: [{...segment, period_rate: 1}]},
    {terms: [{...segment, split: 'c'}]},
    {terms: [{...segment, rate: -1}]},
    {terms: [{...segment, every: 0}]},
    {terms: [{...segment, every_unit: 'q'}]},
    {terms: [{...segment, emis: 0}]},
    {terms: [{...segment, emi: 0}]},
    {
      terms: Array.from({length: 101}, (slot, i) => ({
        ...segment,
        from: i + 1,
        emis: 200,
      })),
    },
  ];
  for (const f of bad)
    assert.equal(
      check('account', 'create', {...loan, ...f}),
      'bad_field',
      JSON.stringify(f)
    );
  assert.equal(
    check('account', 'create', {...account, principal: 100}),
    'bad_field',
    'loan fields on a savings account'
  );
  assert.equal(
    check('account', 'create', {...account, terms: []}),
    'bad_field'
  );
  assert.equal(
    check('account', 'create', {...account, emi_base: 100}),
    'bad_field'
  );
  assert.equal(
    check('account', 'create', {...account, emi_base_on: '2027-01-01'}),
    'bad_field'
  );
});

test('a loan stays the loan it was, and its terms can change', () => {
  const was = {...there, fields: loan};
  assert.equal(
    check(
      'account',
      'update',
      {terms: [segment, {...segment, from: 13, emi: 1300000, emis: 48}]},
      was
    ),
    null
  );
  assert.equal(
    check('account', 'update', {terms: []}, was),
    null,
    'no schedule any more'
  );
  assert.equal(
    check('account', 'update', {type: 'loan_given'}, was),
    'bad_field'
  );
  assert.equal(check('account', 'update', {type: 'savings'}, was), 'bad_field');
  assert.equal(
    check(
      'account',
      'update',
      {type: 'loan_taken', principal: 100},
      {...there, fields: account}
    ),
    'bad_field',
    "a savings account doesn't become a loan"
  );
  // The version that a change claims is not important. An older app also
  // cannot change a loan into a different type of account.
  for (const rules of [2, 3, 4])
    assert.equal(
      check('account', 'update', {type: 'savings'}, was, rules),
      'bad_field',
      `version ${rules}`
    );
});

// --- version 6 ---
// A member's account that a household can use, and the copy of the owner.

const PARTNER = acct(12);
const [P_SAV, P_CARD, L_SAV, MINE] = [20, 21, 22, 23].map(acct);
/**
 * Make an account of a member that a household can use.
 *
 * @param id - The ID of the account.
 * @param more - Other fields of the account.
 * @returns The fields of the account.
 */
const item = (id: Uint8Array, more: Fields = {}): Fields => ({
  id,
  name: 'Savings',
  currency: 'INR',
  minor: 2,
  opened: '2026-12-05',
  stopped: false,
  ...more,
});
// The Savings (20) and the stopped Card (21) of Partner, the Savings of a
// former member (22), and your own account in dollars (23).
const MEMBERS = new Map<number, {owner: Uint8Array; fields: Fields}>([
  [20, {owner: PARTNER, fields: item(P_SAV)}],
  [21, {owner: PARTNER, fields: item(P_CARD, {name: 'Card', stopped: true})}],
  [22, {owner: LEFT, fields: item(L_SAV)}],
  [23, {owner: ME, fields: item(MINE, {currency: 'USD'})}],
]);
const ME_HEX = '06'.repeat(16);

test("a member's account takes transfers either way, with one of the household's own on the other side", () => {
  const t: Fields = {from: P_SAV, to: SAV, amount: 2500000, date: '2026-12-14'};
  assert.equal(v3('transfer', 'create', t), null);
  assert.equal(
    v3('transfer', 'create', {...t, from: SAV, to: P_SAV}),
    null,
    'paying a member back'
  );
  assert.equal(
    v3('transfer', 'create', {...t, date: '2026-12-05'}),
    null,
    "from the account's own starting day"
  );
  assert.equal(
    v3('transfer', 'create', {...t, date: '2026-12-04'}),
    'before_start'
  );
  assert.equal(
    v3('transfer', 'create', {...t, to: MINE}),
    'member_account',
    "two members' accounts"
  );
  assert.equal(
    v3('transfer', 'create', {...t, from: MINE, to: SAV}),
    'missing_field',
    'two currencies: both amounts'
  );
  assert.equal(
    v3('transfer', 'create', {...t, from: P_CARD}),
    'account_closed',
    'stopped'
  );
  assert.equal(
    v3('transfer', 'create', {...t, from: L_SAV}),
    'account_closed',
    "its owner isn't a member"
  );
  assert.equal(
    v3('income', 'create', {...income, account: P_SAV}),
    'member_account'
  );
  assert.equal(
    v3('correction', 'create', {
      account: P_SAV,
      amount: 100,
      date: '2026-12-14',
    }),
    'member_account'
  );
  assert.equal(
    v3('reconcile', 'create', {
      account: P_SAV,
      date: '2026-12-14',
      balance: 0,
      ticked: [],
    }),
    'no_account'
  );
  const onStopped = {...there, fields: {...t, from: P_CARD}};
  assert.equal(
    v3('transfer', 'update', {note: 'x'}, onStopped),
    'account_closed',
    'kept as it is once stopped'
  );
  assert.equal(v3('transfer', 'delete', {}, onStopped), 'account_closed');
});

test("a member's shared accounts: listed on their profile, stopped rather than removed", () => {
  /**
   * Check the creation or an update of my profile, with its shared accounts.
   *
   * @param items - The accounts on the profile.
   * @param existing - The profile as the change finds it.
   * @param c - The context.
   * @param rules - The version of the rules.
   * @returns The code of the problem, or null if there is no problem.
   */
  const mine = (
    items: Fields[],
    existing: Existing = none,
    c = ctx(),
    rules = RULES_VERSION
  ) =>
    v3(
      'profile',
      existing.exists ? 'update' : 'create',
      existing.exists ? {accounts: items} : {name: 'You', accounts: items},
      existing,
      c,
      rules,
      ME_HEX
    );
  const listed = {
    ...there,
    fields: {name: 'You', accounts: [item(MINE, {currency: 'USD'})]},
  };
  assert.equal(mine([item(MINE, {currency: 'USD'})]), null);
  assert.equal(
    mine([item(MINE)], none, ctx(), 5),
    'bad_field',
    'version 5 knows no shared accounts'
  );
  assert.equal(mine([{...item(MINE), extra: 1}]), 'bad_field');
  const {stopped: _, ...noStopped} = item(MINE);
  assert.equal(mine([noStopped]), 'bad_field');
  assert.equal(
    mine([item(acct(40)), item(acct(40))]),
    'bad_field',
    'each once'
  );
  assert.equal(
    mine([item(SAV)]),
    'bad_field',
    "not one of the household's own accounts"
  );
  assert.equal(mine([item(P_SAV)]), 'bad_field', "not another member's");
  assert.equal(
    mine(
      [item(MINE, {currency: 'USD', stopped: true, name: 'Salary account'})],
      listed
    ),
    null,
    'stopped, renamed'
  );
  assert.equal(mine([], listed), 'fixed_field', 'never removed');
  assert.equal(
    mine([item(MINE, {currency: 'INR'})], listed),
    'fixed_field',
    'its currency stays'
  );
  const used = ctx([[MINE, -500, '2026-12-20']]);
  assert.equal(
    mine([item(MINE, {currency: 'USD', opened: '2026-12-20'})], listed, used),
    null
  );
  assert.equal(
    mine([item(MINE, {currency: 'USD', opened: '2026-12-21'})], listed, used),
    'has_entries',
    "not past Home's first entry with it"
  );
});

test("the owner's copy: on one of their open accounts, signed as held, from its starting day", () => {
  const copy: Fields = {
    account: SAV,
    amount: -2500000,
    date: '2026-12-14',
    household: acct(30),
    entry: acct(31),
    where: 'Home',
    other: 'Joint savings',
    recorded_by: PARTNER,
    recorded_by_name: 'Partner',
  };
  assert.equal(v3('moved', 'create', copy), null);
  const {recorded_by_name: _, ...unnamed} = copy;
  assert.equal(
    v3('moved', 'create', unnamed),
    null,
    'who recorded it may have no name'
  );
  assert.equal(v3('moved', 'create', {...copy, amount: 0}), 'bad_field');
  assert.equal(
    v3('moved', 'create', {...copy, date: '2026-11-30'}),
    'before_start'
  );
  assert.equal(
    v3('moved', 'create', {...copy, account: OLD}),
    'account_closed'
  );
  assert.equal(
    v3('moved', 'create', {...copy, account: P_SAV}),
    'member_account'
  );
  assert.equal(
    v3('moved', 'create', copy, none, ctx(), 5),
    'unknown_entity_type'
  );
  assert.equal(
    v3(
      'moved',
      'update',
      {amount: -2400000, date: '2026-12-13'},
      {...there, fields: copy}
    ),
    null
  );
  assert.equal(
    v3('moved', 'update', {entry: acct(32)}, {...there, fields: copy}),
    'fixed_field'
  );
  assert.deepEqual(effects('moved', copy), [[SAV, -2500000]]);
});

// --- budget heads, spends, refunds and moves (version 7) ---

const [FOOD, OLD_GROUP, GROCERIES, TRIP, GONE_HEAD, USED] = [
  40, 41, 50, 51, 52, 53,
].map(acct);
const groceries: Fields = {
  name: 'Groceries',
  group: FOOD,
  currency: 'INR',
  minor: 2,
  kind: 'monthly',
  amount: 800000,
  from: '2026-12-16',
};
const GROUPS = new Map<number, {fields: Fields; deleted: boolean}>([
  [40, {fields: {name: 'Food', colour: 'red'}, deleted: false}],
  [41, {fields: {name: 'Old', colour: 'neutral'}, deleted: true}],
]);
const HEADS = new Map<number, {fields: Fields; deleted: boolean}>([
  [50, {fields: groceries, deleted: false}],
  [51, {fields: {...groceries, name: 'Trip', currency: 'USD'}, deleted: false}],
  [52, {fields: groceries, deleted: true}],
  [53, {fields: groceries, deleted: false}],
  [
    54,
    {
      fields: {
        name: 'Home',
        group: acct(40),
        currency: 'INR',
        minor: 2,
        kind: 'home',
        household: acct(30),
        from: '2026-12-16',
      },
      deleted: false,
    },
  ],
  [
    55,
    {
      fields: {
        name: 'Emergency fund',
        group: acct(40),
        currency: 'INR',
        minor: 2,
        kind: 'target',
        target: 25000000,
        by: '2029-03-31',
        refill: true,
        from: '2026-12-16',
      },
      deleted: false,
    },
  ],
  [
    56,
    {
      fields: {
        name: 'Holiday',
        group: acct(40),
        currency: 'USD',
        minor: 2,
        kind: 'yearly',
        amount: 300000,
        from: '2026-12-16',
      },
      deleted: false,
    },
  ],
]);
const HOME: Fields = {
  name: 'Home',
  currency: 'INR',
  month_day: 1,
  ratio: [
    {
      from: '2026-12-16',
      shares: [
        {member: ME, part: 6000},
        {member: PARTNER, part: 4000},
      ],
    },
  ],
};
const spend: Fields = {
  account: SAV,
  head: GROCERIES,
  amount: 125000,
  date: '2026-12-13',
  note: 'Weekly vegetables',
};
/**
 * Make an item that exists, with its fields.
 *
 * @param f - The fields.
 * @returns The item.
 */
const whole = (f: Fields) => ({...there, fields: f});

test("a group: a name and one of the colours, and it goes only once it's empty", () => {
  assert.equal(v3('group', 'create', {name: 'Food', colour: 'red'}), null);
  assert.equal(
    v3('group', 'create', {name: 'Food', colour: 'chartreuse'}),
    'bad_field'
  );
  assert.equal(v3('group', 'create', {name: 'Food'}), 'missing_field');
  assert.equal(
    v3(
      'group',
      'update',
      {name: 'Eating', colour: 'neutral'},
      whole({name: 'Food', colour: 'red'})
    ),
    null
  );
  assert.equal(
    v3(
      'group',
      'delete',
      {},
      whole({name: 'Food', colour: 'red'}),
      ctx(),
      RULES_VERSION,
      '28'.repeat(16)
    ),
    'has_heads'
  );
  assert.equal(
    v3('group', 'delete', {}, whole({name: 'Old', colour: 'red'})),
    null
  );
  assert.equal(
    v3('group', 'create', {name: 'Food', colour: 'red'}, none, ctx(), 6),
    'unknown_entity_type'
  );
});

test("a budget head: its kind's amounts, in a live group", () => {
  assert.equal(v3('head', 'create', groceries), null);
  assert.equal(
    v3('head', 'create', {...groceries, kind: 'yearly', amount: 2400000}),
    null
  );
  assert.equal(
    v3('head', 'create', {
      ...groceries,
      kind: 'years',
      amount: 7200000,
      every: 3,
    }),
    null
  );
  assert.equal(
    v3('head', 'create', {...groceries, kind: 'years', amount: 7200000}),
    'missing_field',
    'every few years needs how many'
  );
  assert.equal(
    v3('head', 'create', {
      ...groceries,
      kind: 'years',
      amount: 7200000,
      every: 1,
    }),
    'bad_field'
  );
  assert.equal(
    v3('head', 'create', {...groceries, every: 3}),
    'bad_field',
    'only every few years has a number of years'
  );
  const target: Fields = {
    ...groceries,
    kind: 'target',
    amount: 0,
    target: 12000000,
    by: '2027-11-30',
    refill: true,
  };
  assert.equal(v3('head', 'create', target), null);
  assert.equal(
    v3('head', 'create', {...target, refill: false}),
    null,
    "what's been put in counts"
  );
  assert.equal(v3('head', 'create', {...target, by: ''}), 'missing_field');
  const {refill: _, ...noRefill} = target;
  assert.equal(
    v3('head', 'create', noRefill),
    'missing_field',
    'a target says what spending early does'
  );
  assert.equal(
    v3('head', 'create', {...groceries, refill: true}),
    'bad_field',
    'only a target'
  );
  const {from: __, ...noFrom} = groceries;
  assert.equal(
    v3('head', 'create', noFrom),
    'missing_field',
    'the day it was added'
  );
  assert.equal(
    v3('head', 'update', {from: '2026-12-01'}, whole(groceries)),
    'fixed_field'
  );
  assert.equal(
    v3('head', 'create', {...target, amount: 1000000}),
    'bad_field',
    "a target's monthly amount is worked out"
  );
  assert.equal(
    v3('head', 'create', {...groceries, amount: 0}),
    'missing_field'
  );
  assert.equal(v3('head', 'create', {...groceries, target: 5}), 'bad_field');
  assert.equal(
    v3('head', 'create', {...groceries, kind: 'weekly'}),
    'bad_field'
  );
  assert.equal(
    v3('head', 'create', {...groceries, group: OLD_GROUP}),
    'no_group'
  );
  assert.equal(
    v3('head', 'create', {...groceries, group: acct(49)}),
    'no_group'
  );
  assert.equal(
    v3('head', 'create', groceries, none, ctx(), 6),
    'unknown_entity_type'
  );
});

test("a budget head comes after the day the month starts, and with two members, after Home's ratio or with its own shares", () => {
  const {ratio: _, ...noRatio} = HOME;
  assert.equal(
    v3(
      'head',
      'create',
      groceries,
      none,
      ctx([], {name: 'Home', currency: 'INR'})
    ),
    'no_month_day'
  );
  assert.equal(
    v3('head', 'create', groceries, none, ctx([], null)),
    'no_month_day',
    'no record yet'
  );
  assert.equal(
    v3('head', 'create', groceries, none, ctx([], noRatio)),
    'no_ratio'
  );
  const own = {
    ...groceries,
    shares: [
      {member: ME, part: 5000},
      {member: PARTNER, part: 5000},
    ],
  };
  assert.equal(
    v3('head', 'create', own, none, ctx([], noRatio)),
    null,
    'its own shares'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {name: 'Food shopping'},
      whole(groceries),
      ctx([], noRatio)
    ),
    null,
    "only when it's made"
  );
});

test('the group colours the rules allow are the ones the screens name', () => {
  assert.deepEqual(
    GROUP_COLOURS,
    COLOUR_NAMES.map(([id]) => id)
  );
});

test("a budget head's kind can change while it's unused, with what no longer applies set to none", () => {
  const unused = whole(groceries);
  assert.equal(
    v3(
      'head',
      'update',
      {
        kind: 'target',
        amount: 0,
        target: 12000000,
        by: '2027-11-30',
        refill: true,
      },
      unused
    ),
    null
  );
  assert.equal(
    v3(
      'head',
      'update',
      {kind: 'target', target: 12000000, by: '2027-11-30', refill: true},
      unused
    ),
    'bad_field',
    'the monthly amount stays unless cleared'
  );
  const target = whole({
    ...groceries,
    kind: 'target',
    amount: 0,
    target: 12000000,
    by: '2027-11-30',
    refill: true,
  });
  assert.equal(
    v3(
      'head',
      'update',
      {kind: 'monthly', amount: 800000, target: 0, by: ''},
      target
    ),
    'bad_field',
    'refill stays unless cleared'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {kind: 'monthly', amount: 800000, target: 0, by: '', refill: false},
      target
    ),
    null
  );
  assert.equal(v3('head', 'update', {currency: 'USD'}, unused), 'fixed_field');
});

/**
 * Make the part of a member in the shares of a head.
 *
 * @param a - The member.
 * @param part - The part of the member, in hundredths of a percent.
 * @returns The share.
 */
function memberShare(a: Uint8Array, part: number) {
  return {member: a, part};
}

test("a budget head's own shares: every current member once, adding up to 100%", () => {
  assert.equal(
    v3('head', 'create', {
      ...groceries,
      shares: [memberShare(ME, 6000), memberShare(PARTNER, 4000)],
    }),
    null
  );
  assert.equal(
    v3('head', 'create', {...groceries, shares: []}),
    null,
    "none: Home's ratio applies"
  );
  assert.equal(
    v3('head', 'create', {
      ...groceries,
      shares: [memberShare(ME, 6000), memberShare(PARTNER, 3000)],
    }),
    'bad_field',
    'adds up to 90%'
  );
  assert.equal(
    v3('head', 'create', {
      ...groceries,
      shares: [memberShare(ME, 5000), memberShare(ME, 5000)],
    }),
    'bad_field',
    'a member twice'
  );
  assert.equal(
    v3('head', 'create', {...groceries, shares: [memberShare(ME, 10000)]}),
    'bad_shares',
    'Partner left out'
  );
  assert.equal(
    v3('head', 'create', {
      ...groceries,
      shares: [memberShare(ME, 6000), memberShare(LEFT, 4000)],
    }),
    'bad_shares',
    'not a member'
  );
});

test('a used budget head: only its group and name change (name from version 20), and it stays', () => {
  const used = whole(groceries);
  /**
   * Check a change to the used Groceries head.
   *
   * @param action - The action of the change.
   * @param payload - The fields of the change.
   * @param rules - The version of the rules.
   * @returns The code of the problem, or null if there is no problem.
   */
  const at = (action: string, payload: Fields, rules = RULES_VERSION) =>
    v3('head', action, payload, used, ctx(), rules, '35'.repeat(16));
  assert.equal(at('update', {group: FOOD}), null);
  assert.equal(at('update', {name: 'Food shopping'}), null);
  assert.equal(at('update', {name: 'Food shopping'}, 19), 'head_used');
  assert.equal(at('update', {amount: 900000, group: FOOD}), 'head_used');
  assert.equal(at('delete', {}), 'head_used');
  assert.equal(v3('head', 'delete', {}, used), null, 'unused: it can go');
});

test("a target's choices: only grow, even once it's used, with a higher target or a later month", () => {
  const holiday = {
    ...groceries,
    kind: 'target',
    amount: 0,
    target: 12000000,
    by: '2027-11-30',
    refill: true,
  };
  const answered = [{month: '2027-12-01', choice: 'pause'}];
  /**
   * Make a check of an update to the used holiday target.
   *
   * @param choices - The choices that the head already has.
   * @returns A function that checks an update with its fields. The function
   *   gives the code of the problem, or null if there is no problem.
   */
  const used =
    (choices: Fields[] = []) =>
    (payload: Fields) =>
      v3(
        'head',
        'update',
        payload,
        whole({...holiday, choices}),
        ctx(),
        RULES_VERSION,
        '35'.repeat(16)
      );
  assert.equal(used()({choices: answered}), null, 'allowed on a used head');
  assert.equal(
    used()({choices: [{month: '2027-12-01', choice: 5}]}),
    'bad_field',
    "a choice that isn't text is refused, not thrown: it came from another member's app"
  );
  assert.equal(
    used(answered)({
      choices: [...answered, {month: '2027-12-01', choice: 'stop'}],
    }),
    null,
    'asked again for the same month'
  );
  assert.equal(
    used(answered)({choices: [{month: '2027-12-01', choice: 'stop'}]}),
    'already_answered',
    'built on an older list'
  );
  assert.equal(
    used(answered)({choices: answered}),
    'already_answered',
    'nothing added'
  );
  assert.equal(
    used()({
      choices: [{month: '2027-12-01', choice: 'raise', target: 15000000}],
    }),
    null
  );
  assert.equal(
    used()({
      choices: [{month: '2027-12-01', choice: 'raise', target: 12000000}],
    }),
    'bad_field',
    'not higher'
  );
  assert.equal(
    used()({
      choices: [{month: '2027-12-01', choice: 'more_time', by: '2028-03-31'}],
    }),
    null
  );
  assert.equal(
    used()({
      choices: [{month: '2027-12-01', choice: 'more_time', by: '2027-10-31'}],
    }),
    'bad_field',
    'not later'
  );
  assert.equal(
    used()({choices: [{month: '2027-12-01', choice: 'more_time'}]}),
    'bad_field',
    'more time needs a month'
  );
  assert.equal(
    used()({choices: [{month: '2027-12-01', choice: 'stop', target: 5}]}),
    'bad_field'
  );
  assert.equal(
    used()({choices: [{month: '2027-12-01', choice: 'wait'}]}),
    'bad_field'
  );
  assert.equal(
    v3('head', 'create', {...holiday, choices: answered}),
    'bad_field',
    'not on a new head'
  );
  assert.equal(
    v3('head', 'update', {choices: answered}, whole(groceries)),
    'bad_field',
    'targets only'
  );
});

test("a target's month is the month it's added in, or later", () => {
  const holiday = {
    ...groceries,
    kind: 'target',
    amount: 0,
    target: 12000000,
    refill: true,
  };
  assert.equal(
    v3('head', 'create', {...holiday, by: '2026-12-31'}),
    null,
    'this month'
  );
  assert.equal(
    v3('head', 'create', {...holiday, by: '2026-11-30'}),
    'bad_field'
  );
});

test('a spend or refund: on an open account, against a live budget head, both amounts across currencies', () => {
  for (const type of ['spend', 'refund']) {
    assert.equal(v3(type, 'create', spend), null, type);
    assert.equal(
      v3(type, 'create', {...spend, head: GONE_HEAD}),
      'no_head',
      type
    );
    assert.equal(
      v3(type, 'create', {...spend, head: acct(59)}),
      'no_head',
      type
    );
    assert.equal(
      v3(type, 'create', {...spend, account: OLD}),
      'account_closed',
      type
    );
    assert.equal(
      v3(type, 'create', {...spend, date: '2026-11-30'}),
      'before_start',
      type
    );
    assert.equal(
      v3(type, 'create', {...spend, amount_head: 125000}),
      'bad_field',
      `${type}: one currency, one amount`
    );
    assert.equal(
      v3(type, 'create', {...spend, account: TRAVEL, amount: 4200}),
      'missing_field',
      `${type}: dollars on a rupee head`
    );
    assert.equal(
      v3(type, 'create', {
        ...spend,
        account: TRAVEL,
        amount: 4200,
        amount_head: 352000,
        amount_main: 352000,
      }),
      null,
      type
    );
    assert.equal(
      v3(
        type,
        'create',
        {...spend, account: TRAVEL, amount: 4200, amount_head: 352000},
        none,
        ctx(),
        23
      ),
      null,
      `${type}: version 23 asked no main amount`
    );
    assert.equal(
      v3(type, 'create', {...spend, account: P_SAV}),
      null,
      `${type}: on a member's account, from version 9`
    );
    assert.equal(
      v3(type, 'create', {...spend, account: P_SAV}, none, ctx(), 8),
      'member_account',
      `${type}: version 8`
    );
    assert.equal(
      v3(type, 'update', {head: TRIP}, whole(spend)),
      'missing_field',
      `${type}: moved to a dollar head`
    );
    assert.equal(
      v3(type, 'create', spend, none, ctx(), 6),
      'unknown_entity_type',
      type
    );
  }
  assert.deepEqual(effects('spend', spend), [[SAV, -125000]]);
  assert.deepEqual(effects('refund', spend), [[SAV, 125000]]);
  assert.deepEqual(
    headEffects('spend', {
      ...spend,
      account: TRAVEL,
      amount: 4200,
      amount_head: 352000,
    }),
    [[GROCERIES, -352000]]
  );
  assert.deepEqual(headEffects('refund', spend), [[GROCERIES, 125000]]);
});

test('spends tighten the account rules and can be ticked, whatever version a change carries', () => {
  const sav = {...there, fields: account};
  const spent = ctx([[SAV, -125000, '2026-12-13']]);
  assert.equal(
    v3('account', 'delete', {}, sav, spent, 6, SAV_HEX),
    'has_entries'
  );
  assert.equal(
    v3(
      'account',
      'update',
      {closed: true},
      {...there, fields: {...account, opening: 0}},
      spent,
      6,
      SAV_HEX
    ),
    'not_zero'
  );
  const reconcile: Fields = {
    account: SAV,
    date: '2026-12-14',
    balance: 11875000,
    ticked: [acct(13)],
  };
  assert.equal(
    v3('reconcile', 'create', reconcile, none, ctx(), 6),
    null,
    'a spend ticked by a version 6 reconcile'
  );
});

test("a move: between two budget heads in one currency, or to or from what's not yet given to one, never changed", () => {
  const move: Fields = {
    from: GROCERIES,
    to: USED,
    amount: 200000,
    date: '2026-12-15',
  };
  assert.equal(v3('move', 'create', move), null);
  assert.equal(
    v3('move', 'create', {
      to: GROCERIES,
      amount: 200000,
      date: '2026-12-15',
      note: 'Birthday month',
    }),
    null,
    "from what's not given yet"
  );
  assert.equal(
    v3('move', 'create', {from: GROCERIES, amount: 200000, date: '2026-12-15'}),
    null,
    "back to what's not given yet"
  );
  assert.equal(
    v3('move', 'create', {amount: 200000, date: '2026-12-15'}),
    'missing_field'
  );
  assert.equal(v3('move', 'create', {...move, to: GROCERIES}), 'same_head');
  assert.equal(
    v3('move', 'create', {...move, to: TRIP}),
    'bad_field',
    'rupees into a dollar head'
  );
  assert.equal(v3('move', 'create', {...move, to: GONE_HEAD}), 'no_head');
  assert.equal(
    v3('move', 'update', {note: 'Oops'}, whole(move)),
    'fixed_field',
    'delete it and move again'
  );
  assert.equal(v3('move', 'delete', {}, whole(move)), null);
  assert.deepEqual(headEffects('move', move), [
    [GROCERIES, -200000],
    [USED, 200000],
  ]);
  assert.deepEqual(headEffects('move', {to: GROCERIES, amount: 200000}), [
    [GROCERIES, 200000],
  ]);
});

test("the day the month starts is set once; Home's ratio is only added to", () => {
  /**
   * Check an update to the workspace Home, in INR.
   *
   * @param f - The fields that the update changes.
   * @returns The code of the problem, or null if there is no problem.
   */
  const ws = (f: Fields) =>
    contentProblem(
      WS,
      'workspace',
      WS,
      'update',
      f,
      {...there, fields: {name: 'Home', currency: 'INR'}},
      RULES_VERSION,
      ctx()
    );
  /**
   * Check an update to the workspace Home, which has some fields set already.
   *
   * @param f - The fields that the update changes.
   * @param now - The fields that are set now, in addition to the name.
   * @returns The code of the problem, or null if there is no problem.
   */
  const set = (f: Fields, now: Fields) =>
    contentProblem(
      WS,
      'workspace',
      WS,
      'update',
      f,
      {...there, fields: {name: 'Home', ...now}},
      RULES_VERSION,
      ctx()
    );
  assert.equal(ws({month_day: 31}), null);
  assert.equal(ws({month_day: 32}), 'bad_field');
  assert.equal(set({month_day: 1}, {month_day: 31}), 'already_set');
  assert.equal(
    contentProblem(
      WS,
      'workspace',
      WS,
      'create',
      {month_day: 5},
      none,
      RULES_VERSION,
      ctx()
    ),
    null,
    "a personal workspace's first record"
  );
  assert.equal(
    contentProblem(
      WS,
      'workspace',
      WS,
      'update',
      {month_day: 5},
      there,
      6,
      ctx()
    ),
    'bad_field',
    'version 6 knows no month'
  );
  const first = {
    from: '2026-12-16',
    shares: [
      {member: ME, part: 6000},
      {member: PARTNER, part: 4000},
    ],
  };
  const second = {
    from: '2027-01-01',
    shares: [
      {member: ME, part: 5000},
      {member: PARTNER, part: 5000},
    ],
  };
  assert.equal(ws({ratio: [first]}), null);
  assert.equal(
    set({ratio: [first, second]}, {ratio: [first]}),
    null,
    'a new day added'
  );
  assert.equal(
    set({ratio: [second]}, {ratio: [first]}),
    'already_set',
    'the first day replaced, or set twice at once'
  );
  assert.equal(
    set({ratio: [first, {...second, from: '2026-12-01'}]}, {ratio: [first]}),
    'bad_field',
    'days out of order'
  );
  assert.equal(
    ws({ratio: [{...first, shares: [{member: ME, part: 10000}]}]}),
    'bad_shares',
    'Partner left out'
  );
  assert.equal(ws({ratio: [{...first, shares: []}]}), 'bad_field', 'nobody');
});

// --- income (version 8) ---
// Expected income, leftovers, and amounts in the main currency.

test("expected income: set once, from a month's first day, once the month's day and main currency are", () => {
  /**
   * Check an update to the workspace.
   *
   * @param f - The fields that the update changes.
   * @param now - The fields of the workspace now.
   * @param rules - The version of the rules.
   * @returns The code of the problem, or null if there is no problem.
   */
  const ws = (f: Fields, now: Fields = HOME, rules = RULES_VERSION) =>
    contentProblem(WS, 'workspace', WS, 'update', f, whole(now), rules, ctx());
  const first = {from: '2026-12-01', amount: 12000000};
  assert.equal(ws({expected: [first]}), null);
  assert.equal(
    ws(
      {expected: [first, {from: '2027-01-01', amount: 13000000}]},
      {...HOME, expected: [first]}
    ),
    'already_set',
    'changing it waits for step 5'
  );
  assert.equal(
    ws({expected: [{...first, amount: 1}]}, {...HOME, expected: [first]}),
    'already_set'
  );
  assert.equal(
    ws({expected: [{...first, from: '2026-12-18'}]}),
    'bad_field',
    "not a month's first day"
  );
  assert.equal(ws({expected: [{...first, amount: 0}]}), 'bad_field');
  assert.equal(
    ws({expected: [first]}, {name: 'Home', currency: 'INR'}),
    'missing_field',
    "no month's day yet"
  );
  assert.equal(
    ws({expected: [first]}, {name: 'Home', month_day: 1}),
    'missing_field',
    'no main currency yet'
  );
  assert.equal(
    ws({expected: [first]}, HOME, 7),
    'bad_field',
    'version 7 knows no expected income'
  );
});

/**
 * Check an update to the record of the workspace.
 *
 * @param f - The fields that the update changes.
 * @param now - The fields of the record now.
 * @param rules - The version of the rules.
 * @returns The code of the problem, or null if there is no problem.
 */
function workspaceUpdate(f: Fields, now: Fields, rules = RULES_VERSION) {
  return contentProblem(
    WS,
    'workspace',
    WS,
    'update',
    f,
    whole(now),
    rules,
    ctx()
  );
}

test("from version 8 the main currency stays once it's set", () => {
  assert.equal(workspaceUpdate({currency: 'USD'}, HOME), 'already_set');
  assert.equal(
    workspaceUpdate({currency: 'INR'}, {name: 'Home'}),
    null,
    'set the first time'
  );
  assert.equal(
    workspaceUpdate({currency: 'USD'}, HOME, 7),
    null,
    'a version 7 change keeps its verdict'
  );
});

test('a budget head, move or income in another currency also says what it is in the main currency', () => {
  const trip = {...groceries, name: 'Trip', currency: 'USD'};
  assert.equal(v3('head', 'create', trip), 'missing_field');
  assert.equal(v3('head', 'create', {...trip, amount_main: 68000000}), null);
  assert.equal(
    v3('head', 'create', {...groceries, amount_main: 800000}),
    'bad_field',
    'rupees in rupees'
  );
  assert.equal(
    v3('head', 'create', trip, none, ctx(), 7),
    null,
    'version 7 had no such field'
  );
  assert.equal(
    v3('head', 'update', {group: FOOD}, whole(trip)),
    null,
    'a head made before it, given a new group'
  );
  assert.equal(
    v3('head', 'update', {amount: 900000}, whole(trip)),
    'missing_field',
    'its amount changed while unused'
  );
  const into: Fields = {to: TRIP, amount: 500, date: '2026-12-20'};
  assert.equal(
    v3('move', 'create', into),
    'missing_field',
    "dollars from what's not given yet"
  );
  assert.equal(v3('move', 'create', {...into, amount_main: 42500}), null);
  assert.equal(
    v3('move', 'create', {
      to: GROCERIES,
      amount: 500,
      date: '2026-12-20',
      amount_main: 500,
    }),
    'bad_field'
  );
  assert.equal(
    v3('move', 'create', {
      from: GROCERIES,
      to: USED,
      amount: 500,
      date: '2026-12-20',
      amount_main: 500,
    }),
    'bad_field',
    'between two heads'
  );
  assert.equal(v3('move', 'create', into, none, ctx(), 7), null);
  const dollars: Fields = {...income, account: TRAVEL};
  assert.equal(v3('income', 'create', dollars), 'missing_field');
  assert.equal(
    v3('income', 'create', {...dollars, amount_main: 722500000}),
    null
  );
  assert.equal(
    v3('income', 'create', {...income, amount_main: 1}),
    'bad_field'
  );
  assert.equal(v3('income', 'create', dollars, none, ctx(), 7), null);
  assert.equal(
    v3('income', 'update', {note: 'Bonus'}, whole(dollars)),
    null,
    'made before it'
  );
  assert.equal(
    v3(
      'income',
      'update',
      {account: SAV, amount_main: 0},
      whole({...dollars, amount_main: 722500000})
    ),
    null,
    'moved to a rupee account'
  );
});

test("a leftover: an open account of the workspace's own in its main currency, not a card or loan, once a month, kept as it is", () => {
  const nov: Fields = {month: '2026-12-01', account: SAV};
  assert.equal(v3('leftover', 'create', nov), null);
  assert.equal(
    v3('leftover', 'create', {...nov, month: '2026-11-01'}),
    'already_answered',
    'someone answered it first'
  );
  assert.equal(
    v3('leftover', 'create', {...nov, month: '2026-12-05'}),
    'bad_field',
    "not a month's first day"
  );
  assert.equal(
    v3('leftover', 'create', {...nov, account: TRAVEL}),
    'bad_field',
    'dollars'
  );
  assert.equal(
    v3('leftover', 'create', {...nov, account: OLD}),
    'account_closed'
  );
  assert.equal(v3('leftover', 'create', {...nov, account: GONE}), 'no_account');
  assert.equal(
    v3('leftover', 'create', {...nov, account: P_SAV}),
    'no_account',
    "a member's account"
  );
  assert.equal(
    v3('leftover', 'update', {account: CASH}, whole(nov)),
    'fixed_field'
  );
  assert.equal(v3('leftover', 'delete', {}, whole(nov)), 'not_deletable');
  assert.equal(
    v3('leftover', 'create', nov, none, ctx(), 7),
    'unknown_entity_type'
  );
});

// --- Home and its members (version 9) ---

const HOUSEHOLD = acct(30);
const HOME_HEAD = acct(54);
const homeHead: Fields = {
  name: 'Home',
  group: FOOD,
  currency: 'INR',
  minor: 2,
  kind: HOME_KIND,
  household: HOUSEHOLD,
  from: '2026-12-16',
};

test('a Home head: its household and currency, nothing to plan, one per household and currency, never deleted', () => {
  assert.equal(v3('head', 'create', {...homeHead, currency: 'USD'}), null);
  assert.equal(
    v3('head', 'create', {...homeHead, household: acct(31)}),
    null,
    'another household'
  );
  assert.equal(
    v3('head', 'create', homeHead),
    'already_set',
    'a second for Home in rupees'
  );
  assert.equal(
    v3(
      'head',
      'create',
      {...homeHead, currency: 'USD'},
      none,
      ctx([], {currency: 'INR'})
    ),
    null,
    "before the month's day"
  );
  assert.equal(
    v3('head', 'create', {...groceries}, none, ctx([], {currency: 'INR'})),
    'no_month_day',
    'other heads still wait for it'
  );
  assert.equal(
    v3('head', 'create', {...homeHead, currency: 'USD'}, none, ctx(), 8),
    'bad_field',
    'version 8 knows no Home heads'
  );
  const {household: _, ...noHousehold} = homeHead;
  assert.equal(
    v3('head', 'create', {...noHousehold, currency: 'USD'}),
    'missing_field'
  );
  assert.equal(
    v3('head', 'create', {...groceries, household: HOUSEHOLD}),
    'bad_field',
    'a household only on a Home head'
  );
  for (const [k, v] of [
    ['amount', 100],
    ['target', 100],
    ['shares', []],
    ['refill', true],
    ['amount_main', 100],
  ] as Array<[string, Fields[string]]>) {
    assert.equal(
      v3('head', 'create', {...homeHead, currency: 'USD', [k]: v}),
      'bad_field',
      k
    );
  }
  const existing = {...there, fields: homeHead};
  assert.equal(
    v3('head', 'delete', {}, existing, ctx(), RULES_VERSION, '36'.repeat(16)),
    'not_deletable'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {name: 'Our flat'},
      existing,
      ctx(),
      RULES_VERSION,
      '36'.repeat(16)
    ),
    null,
    'renamed'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {kind: 'monthly', amount: 100},
      existing,
      ctx(),
      RULES_VERSION,
      '36'.repeat(16)
    ),
    'bad_field',
    'not to another kind'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {kind: HOME_KIND, household: HOUSEHOLD},
      whole(groceries)
    ),
    'fixed_field'
  );
  assert.equal(
    v3('head', 'update', {kind: HOME_KIND}, whole(groceries)),
    'bad_field',
    'nor from one'
  );
});

test("a month's share: on a Home head, its heads adding up to it, once a month, kept in step", () => {
  const share: Fields = {
    head: HOME_HEAD,
    month: '2026-12-01',
    amount: 3810000,
    heads: [
      {name: 'Rent', amount: 2400000},
      {name: 'Groceries', amount: 1410000},
    ],
  };
  assert.equal(v3('share', 'create', share), null);
  assert.equal(
    v3('share', 'create', {...share, heads: [], amount: 0}),
    null,
    'nothing yet'
  );
  assert.equal(
    v3('share', 'create', {...share, amount_main: 3240000}),
    null,
    'in your main currency too (19b)'
  );
  assert.equal(
    v3('share', 'create', {...share, amount: 3810001}),
    'bad_field',
    'adds up'
  );
  assert.equal(
    v3('share', 'create', {...share, head: GROCERIES}),
    'no_head',
    'a Home head only'
  );
  assert.equal(
    v3('share', 'create', {...share, month: '2026-11-01'}),
    'already_set',
    'once a month'
  );
  assert.equal(
    v3('share', 'create', {
      ...share,
      heads: [{name: 'Rent', amount: 3810000, extra: 1}],
    }),
    'bad_field'
  );
  assert.equal(
    v3('share', 'create', share, none, ctx(), 8),
    'unknown_entity_type'
  );
  assert.equal(
    v3(
      'share',
      'update',
      {amount: 3900000, heads: [{name: 'Rent', amount: 3900000}]},
      whole(share)
    ),
    null,
    'a head added mid-month'
  );
  assert.equal(
    v3('share', 'update', {month: '2027-01-01'}, whole(share)),
    'fixed_field'
  );
  assert.equal(v3('share', 'delete', {}, whole(share)), null);
  assert.equal(
    headEffects('share', share).length,
    0,
    "a month's money, not a spend or move"
  );
});

test("the owner's copy from version 9: what it copies, out of your Home head", () => {
  const copy: Fields = {
    account: SAV,
    amount: -3500000,
    date: '2026-12-02',
    household: HOUSEHOLD,
    entry: acct(31),
    where: 'Home',
    other: 'Joint savings',
    recorded_by: ME,
    kind: 'transfer',
    head: HOME_HEAD,
  };
  assert.equal(v3('moved', 'create', copy), null);
  assert.deepEqual(headEffects('moved', copy), [[HOME_HEAD, -3500000]]);
  assert.deepEqual(
    headEffects('moved', {...copy, amount: 500000}),
    [[HOME_HEAD, 500000]],
    'money back goes back in'
  );
  const cabs: Fields = {
    ...copy,
    amount: -34000,
    kind: 'spend',
    spent_on: 'Cabs',
  };
  assert.equal(v3('moved', 'create', cabs), null);
  assert.equal(
    v3('moved', 'create', {...copy, spent_on: 'Cabs'}),
    'bad_field',
    "a transfer names no head of Home's"
  );
  assert.equal(
    v3('moved', 'create', {...copy, head: GROCERIES}),
    'no_head',
    'your Home head only'
  );
  assert.equal(
    v3('moved', 'create', {...copy, amount_head: 3500000}),
    'bad_field',
    'one currency, one amount'
  );
  const dollars: Fields = {...copy, account: TRAVEL, amount: -40000};
  assert.equal(
    v3('moved', 'create', dollars),
    'missing_field',
    'dollars out of a rupee Home head'
  );
  assert.equal(v3('moved', 'create', {...dollars, amount_head: 3400000}), null);
  assert.deepEqual(headEffects('moved', {...dollars, amount_head: 3400000}), [
    [HOME_HEAD, -3400000],
  ]);
  assert.equal(
    v3('moved', 'create', copy, none, ctx(), 8),
    'bad_field',
    'version 8 knows none of it'
  );
  const {head: _, kind: __, ...old} = copy;
  assert.deepEqual(
    headEffects('moved', old),
    [],
    'a copy without a head touches none'
  );
  assert.equal(
    v3('moved', 'update', {kind: 'spend'}, whole(copy)),
    'fixed_field'
  );
});

test("a head's own shares when members change: only added to, from later days, over every member, even once used", () => {
  const own: Fields = {
    ...groceries,
    name: 'Electricity',
    shares: [
      {member: ME, part: 5000},
      {member: PARTNER, part: 5000},
    ],
  };
  /**
   * Make the shares of a head from a later day.
   *
   * @param from - The first day of the shares.
   * @param shares - The part of each member.
   * @returns The shares, with their first day.
   */
  const later = (
    from: string,
    shares = [
      {member: ME, part: 5000},
      {member: PARTNER, part: 5000},
    ]
  ) => ({from, shares});
  const used = '35'.repeat(16);
  assert.equal(
    v3(
      'head',
      'update',
      {reshared: [later('2027-01-01')]},
      whole(own),
      ctx(),
      RULES_VERSION,
      used
    ),
    null,
    'used, still reshared'
  );
  assert.equal(
    v3('head', 'update', {reshared: [later('2027-01-01')]}, whole(groceries)),
    'bad_field',
    'only a head with its own shares'
  );
  assert.equal(
    v3('head', 'update', {reshared: [later('2026-12-16')]}, whole(own)),
    'bad_field',
    'after the day it was added'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {reshared: [later('2027-01-01', [{member: ME, part: 10000}])]},
      whole(own)
    ),
    'bad_shares'
  );
  const once = {...own, reshared: [later('2027-01-01')]};
  assert.equal(
    v3(
      'head',
      'update',
      {reshared: [later('2027-01-01'), later('2027-02-01')]},
      whole(once)
    ),
    null
  );
  assert.equal(
    v3(
      'head',
      'update',
      {reshared: [later('2027-01-01'), later('2027-01-01')]},
      whole(once)
    ),
    'bad_field',
    'a later day each time'
  );
  assert.equal(
    v3('head', 'update', {reshared: [later('2027-03-01')]}, whole(once)),
    'already_set',
    'earlier ones stay'
  );
  assert.equal(
    v3('head', 'create', {...own, reshared: [later('2027-01-01')]}),
    'bad_field',
    "not when it's added"
  );
  assert.equal(
    v3(
      'head',
      'update',
      {reshared: [later('2027-01-01')]},
      whole(own),
      ctx(),
      8
    ),
    'bad_field',
    'version 8'
  );
});

// --- version 10: where long-term money is ---

const [FUND, HOLIDAY, CARD] = [55, 56, 24].map(acct);
/**
 * Make the context of these tests, with some changes.
 *
 * @param c - The changes.
 * @returns The context.
 */
const holds = (c: Partial<Context>) => ({...ctx(), ...c});

test('a transfer can be for a long-term head an account on either side can hold', () => {
  assert.equal(v3('transfer', 'create', {...transfer, head: FUND}), null);
  assert.equal(
    v3('transfer', 'create', {...transfer, to: CARD, head: FUND}),
    null,
    'paying the card bill from savings'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, head: GROCERIES}),
    'no_head',
    'a monthly head holds nothing elsewhere'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, head: GONE_HEAD}),
    'no_head'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, head: HOLIDAY}),
    'bad_field',
    'neither account is in its currency'
  );
  assert.equal(
    v3('transfer', 'update', {head: FUND}, whole(transfer)),
    null,
    "added later, as for a closed account's money (16c)"
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, head: FUND}, none, ctx(), 9),
    'bad_field',
    'version 9'
  );
});

test("where a head's money already was: an account that can hold it, one per head and account, never changed", () => {
  const x: Fields = {head: FUND, account: SAV, amount: 4000000};
  assert.equal(v3('held', 'create', x), null);
  assert.equal(
    v3('held', 'create', {...x, account: CARD}),
    'bad_field',
    'not a card'
  );
  assert.equal(v3('held', 'create', {...x, account: OLD}), 'account_closed');
  assert.equal(v3('held', 'create', {...x, head: GROCERIES}), 'no_head');
  assert.equal(
    v3('held', 'create', {...x, head: HOLIDAY}),
    'bad_field',
    "in the head's currency"
  );
  assert.equal(
    v3('held', 'create', x, none, holds({held: () => true})),
    'already_set'
  );
  assert.equal(
    v3('held', 'update', {amount: 400000}, whole(x)),
    'fixed_field',
    'deleted and added again instead (12a)'
  );
  assert.equal(v3('held', 'delete', {}, whole(x)), null);
  assert.equal(v3('held', 'create', x, none, ctx(), 9), 'unknown_entity_type');
});

test("an account can't close while it holds or is owed a head's money, nor a head go while money is for it", () => {
  const empty = whole({...account, opening: 0});
  assert.equal(
    v3('account', 'update', {closed: true}, empty, holds({holds: () => true})),
    'holds_money'
  );
  assert.equal(v3('account', 'update', {closed: true}, empty), null);
  assert.equal(
    v3(
      'account',
      'update',
      {closed: true},
      empty,
      holds({holds: () => true}),
      9
    ),
    null,
    'version 9'
  );
  const fund = whole(HEADS.get(55)!.fields);
  assert.equal(
    v3('head', 'delete', {}, fund, holds({headNamed: () => true})),
    'head_used'
  );
  assert.equal(
    v3(
      'head',
      'update',
      {kind: 'monthly', amount: 750000, target: 0, by: ''},
      fund,
      holds({headNamed: () => true})
    ),
    'head_used'
  );
  assert.equal(v3('head', 'delete', {}, fund), null);
});

/**
 * Find the fields of an account, from the accounts that these tests know.
 *
 * @param id - The ID of the account.
 * @returns The fields, or undefined if the tests do not know the account.
 */
function accountFields(id: Uint8Array) {
  return ACCOUNTS.get(id[0])?.fields;
}

/**
 * Find the fields of a head, from the heads that these tests know.
 *
 * @param id - The ID of the head.
 * @returns The fields, or undefined if the tests do not know the head.
 */
function headFields(id: Uint8Array) {
  return HEADS.get(id[0])?.fields;
}

/**
 * Find what an entry adds to what accounts hold for heads, by the first bytes
 * of the IDs.
 *
 * @param type - The type of the entry.
 * @param e - The fields of the entry.
 * @returns The first byte of each account and head, and the amount.
 */
function heldBy(type: string, e: Fields) {
  return heldEffects(type, e, accountFields, headFields).map(([x, h, n]) => [
    x[0],
    h[0],
    n,
  ]);
}

test('what an entry adds to what an account holds for a head', () => {
  assert.deepEqual(heldBy('transfer', {...transfer, head: FUND}), [
    [1, 55, -150000],
    [2, 55, 150000],
  ]);
  assert.deepEqual(
    heldBy('transfer', {...transfer, to: CARD, head: FUND}),
    [[1, 55, -150000]],
    'a card holds nothing'
  );
  assert.deepEqual(
    heldBy('spend', {...spend, head: FUND}),
    [[1, 55, -125000]],
    'spent from an account that holds it (3a)'
  );
  assert.deepEqual(
    heldBy('spend', {...spend, account: CARD, head: FUND}),
    [],
    'on the card: the check shows the gap (3b)'
  );
  assert.deepEqual(heldBy('refund', {...spend, head: FUND}), [[1, 55, 125000]]);
  assert.deepEqual(
    heldBy('held', {head: FUND, account: SAV, amount: 4000000}),
    [[1, 55, 4000000]]
  );
  assert.deepEqual(heldBy('spend', spend), [], 'a monthly head');
});

// --- version 11: EMIs ---

const [CAR, COUSIN, BIKE, ABROAD] = [25, 26, 27, 28].map(acct);
const emi: Fields = {
  loan: CAR,
  account: SAV,
  amount: 1245500,
  principal: 902600,
  due: '2026-12-05',
  head: GROCERIES,
  date: '2026-12-05',
};
const back: Fields = {
  loan: COUSIN,
  account: SAV,
  amount: 500000,
  principal: 460000,
  due: '2026-12-10',
  whose: ME,
  date: '2026-12-10',
};

test("an EMI paid: from one of the workspace's own accounts in the loan's currency, on one budget head", () => {
  assert.equal(v3('emi', 'create', emi), null);
  assert.equal(v3('emi', 'create', {...emi, note: "December's"}), null);
  assert.equal(
    v3('emi', 'create', {...emi, account: CARD}),
    'bad_field',
    'not from a card (8a)'
  );
  assert.equal(
    v3('emi', 'create', {...emi, account: TRAVEL}),
    'bad_field',
    "in the loan's currency"
  );
  assert.equal(
    v3('emi', 'create', {...emi, loan: SAV}),
    'bad_field',
    "a loan's"
  );
  assert.equal(v3('emi', 'create', {...emi, account: OLD}), 'account_closed');
  assert.equal(
    v3('emi', 'create', {...emi, principal: 1245600}),
    'bad_field',
    'no more principal than the amount'
  );
  assert.equal(
    v3('emi', 'create', {...emi, principal: 0}),
    null,
    'all of it interest'
  );
  const {head: _, ...noHead} = emi;
  assert.equal(
    v3('emi', 'create', noHead),
    'bad_field',
    "a loan taken's names a budget head"
  );
  assert.equal(v3('emi', 'create', {...emi, head: GONE_HEAD}), 'no_head');
  assert.equal(
    v3('emi', 'create', {...emi, head: HOLIDAY}),
    'missing_field',
    'a head in another currency asks both amounts'
  );
  assert.equal(
    v3('emi', 'create', {...emi, head: HOLIDAY, amount_head: 15000}),
    null
  );
  assert.equal(
    v3('emi', 'create', {...emi, amount_head: 15000}),
    'bad_field',
    'one currency, one amount'
  );
  assert.equal(
    v3('emi', 'create', {...emi, whose: ME}),
    'bad_field',
    "income is a loan given's"
  );
  assert.equal(
    v3('emi', 'create', {...emi, date: '2026-12-03'}),
    null,
    'paid early'
  );
  assert.equal(
    v3('emi', 'create', {...emi, date: '2026-11-30'}),
    'before_start'
  );
  assert.equal(
    v3('emi', 'create', emi, none, ctx(), 10),
    'unknown_entity_type'
  );
});

test('an EMI pays one due EMI of a loan with a schedule, once; one with none names no day (12b)', () => {
  const {due: _, ...noDue} = emi;
  assert.equal(v3('emi', 'create', noDue), 'missing_field');
  assert.equal(
    v3('emi', 'create', {...emi, due: '2026-11-05'}),
    'already_set',
    "November's is recorded"
  );
  assert.equal(v3('emi', 'create', {...noDue, loan: BIKE}), null);
  assert.equal(v3('emi', 'create', {...emi, loan: BIKE}), 'bad_field');
  assert.equal(
    v3(
      'emi',
      'update',
      {amount: 1250000, principal: 907100, note: 'As the statement says'},
      whole(emi)
    ),
    null,
    'the split, day, account, head and note change (9a)'
  );
  assert.equal(
    v3('emi', 'update', {due: '2027-01-05'}, whole(emi)),
    'fixed_field'
  );
  assert.equal(v3('emi', 'update', {loan: BIKE}, whole(emi)), 'fixed_field');
  assert.equal(v3('emi', 'delete', {}, whole(emi)), null);
});

test('an EMI received: no budget head; its interest is income, whose, in the main currency too', () => {
  assert.equal(v3('emi', 'create', back), null);
  assert.equal(v3('emi', 'create', {...back, head: GROCERIES}), 'bad_field');
  const {whose: _, ...noWhose} = back;
  assert.equal(v3('emi', 'create', noWhose), 'missing_field');
  assert.equal(v3('emi', 'create', {...back, whose: LEFT}), 'not_member');
  const usd: Fields = {
    ...back,
    loan: ABROAD,
    account: TRAVEL,
    amount: 50000,
    principal: 46000,
  };
  assert.equal(
    v3('emi', 'create', usd),
    'missing_field',
    'the interest in the main currency'
  );
  assert.equal(v3('emi', 'create', {...usd, amount_main: 330000}), null);
  assert.equal(
    v3('emi', 'create', {...usd, principal: 50000}),
    null,
    'no interest: nothing to count'
  );
  assert.equal(
    v3('emi', 'create', {...back, amount_main: 1}),
    'bad_field',
    'already in the main currency'
  );
});

/**
 * Find what an EMI does to each account, by the first byte of the account ID.
 *
 * @param e - The fields of the EMI.
 * @returns The first byte of each account, and the amount.
 */
function emiEffects(e: Fields) {
  return effects('emi', e).map(([a, n]) => [a[0], n]);
}

test('what an EMI does: the account by the amount, the loan by the principal, its head by the amount', () => {
  assert.deepEqual(
    emiEffects(emi),
    [
      [1, -1245500],
      [25, 902600],
    ],
    "paid: what's owed falls by the principal"
  );
  assert.deepEqual(
    emiEffects(back),
    [
      [1, 500000],
      [26, -460000],
    ],
    "received: what's owed to you falls"
  );
  assert.deepEqual(
    headEffects('emi', emi).map(([h, n]) => [h[0], n]),
    [[50, -1245500]],
    'the whole EMI, on one head (1b)'
  );
  assert.deepEqual(headEffects('emi', back), []);
  assert.equal(emiInterest(emi), 342900);
});

// --- version 12 ---
// Imports, their entries, and how the app reads the files of a bank.

// An import into Savings and Home card (70), and an import that is already
// undone (72).
const [IMP, UNDONE, H_CARD, LOAN] = [70, 72, 24, 25].map(acct);
const IMPORTS = new Map<number, Fields>([
  [70, {accounts: [acct(1), acct(24)], rows: 42}],
  [72, {accounts: [acct(1)], rows: 18, undone: 16}],
]);

test("an import: open accounts that aren't loans, how many rows; undone once, never deleted", () => {
  const imp: Fields = {accounts: [SAV, H_CARD], rows: 42};
  assert.equal(v3('import', 'create', imp), null);
  assert.equal(v3('import', 'create', {...imp, accounts: []}), 'bad_field');
  assert.equal(
    v3('import', 'create', {...imp, accounts: [SAV, SAV]}),
    'bad_field',
    'each account once'
  );
  assert.equal(
    v3('import', 'create', {...imp, accounts: [LOAN]}),
    'bad_field',
    'not into a loan (17a)'
  );
  assert.equal(
    v3('import', 'create', {...imp, accounts: [OLD]}),
    'account_closed'
  );
  assert.equal(
    v3('import', 'create', {...imp, accounts: [GONE]}),
    'no_account'
  );
  assert.equal(v3('import', 'create', {...imp, rows: 0}), 'bad_field');
  assert.equal(
    v3('import', 'create', {...imp, undone: 0}),
    'bad_field',
    'undone only later'
  );
  assert.equal(
    v3('import', 'create', {...imp, name: 'December statement.csv'}),
    'bad_field',
    "the file's name isn't kept (3b)"
  );
  assert.equal(
    v3('import', 'create', imp, none, ctx(), 11),
    'unknown_entity_type'
  );
  assert.equal(v3('import', 'update', {undone: 40}, whole(imp)), null);
  assert.equal(
    v3('import', 'update', {undone: 43}, whole(imp)),
    'bad_field',
    'no more than it saved'
  );
  assert.equal(
    v3('import', 'update', {undone: 2}, whole({...imp, undone: 40})),
    'already_set'
  );
  assert.equal(v3('import', 'update', {rows: 41}, whole(imp)), 'fixed_field');
  assert.equal(v3('import', 'delete', {}, whole(imp)), 'not_deletable');
});

test('an imported entry names its import; only an imported spend may wait for a budget head', () => {
  const {head: _, ...noHead} = spend;
  assert.equal(
    v3('spend', 'create', {...noHead, import: IMP}),
    null,
    'no budget head yet (14a)'
  );
  assert.equal(
    v3('spend', 'create', noHead),
    'missing_field',
    'by hand, a spend names its head'
  );
  assert.equal(
    v3('spend', 'create', {...noHead, import: IMP, amount_head: 100}),
    'bad_field'
  );
  assert.equal(
    v3('refund', 'create', {...noHead, import: IMP}),
    'missing_field',
    'a refund needs a head (9a)'
  );
  assert.equal(v3('spend', 'create', {...spend, import: IMP}), null);
  assert.equal(
    v3('spend', 'create', {...spend, import: UNDONE}),
    'no_import',
    'not into an undone import'
  );
  assert.equal(
    v3('spend', 'create', {...spend, import: acct(73)}),
    'no_import'
  );
  assert.equal(
    v3('spend', 'create', {...spend, account: CASH, import: IMP}),
    'bad_field',
    'into one of its accounts'
  );
  assert.equal(
    v3('transfer', 'create', {...transfer, import: IMP}),
    null,
    'from one of its accounts'
  );
  assert.equal(
    v3('income', 'create', {...income, kind: 'other', import: IMP}),
    null
  );
  assert.equal(
    v3('spend', 'create', {...spend, import: IMP}, none, ctx(), 11),
    'bad_field',
    "an older app's"
  );
  const waiting = whole({...noHead, import: IMP});
  assert.equal(
    v3('spend', 'update', {head: GROCERIES}, waiting),
    null,
    'given a head later'
  );
  assert.equal(v3('spend', 'update', {import: UNDONE}, waiting), 'fixed_field');
  assert.deepEqual(
    headEffects('spend', {...noHead, import: IMP}),
    [],
    "counts in what's not given to a head yet"
  );
  assert.deepEqual(effects('spend', {...noHead, import: IMP}), [
    [SAV, -125000],
  ]);
});

test("how an account's bank files are read: one record per account, the columns its amounts need", () => {
  const cols: Fields = {
    account: SAV,
    amounts: 'two',
    names: {
      date: 'Txn Date',
      out: 'Withdrawal Amt.',
      in: 'Deposit Amt.',
      note: 'Narration',
    },
    date_format: 'dmy',
  };
  assert.equal(v3('columns', 'create', cols), null);
  assert.equal(
    v3('columns', 'create', {
      ...cols,
      names: {date: 'Txn Date', out: 'Withdrawal Amt.'},
    }),
    'missing_field'
  );
  assert.equal(
    v3('columns', 'create', {
      ...cols,
      names: {date: 'Txn Date', amount: 'Amount'},
      amounts: 'signed',
    }),
    null
  );
  assert.equal(
    v3('columns', 'create', {
      ...cols,
      names: {date: 'Date', amount: 'Amount'},
      amounts: 'drcr',
    }),
    'missing_field'
  );
  assert.equal(
    v3('columns', 'create', {
      ...cols,
      names: {date: 'Date', amount: 'Amount', drcr: 'Dr/Cr'},
      amounts: 'drcr',
    }),
    null
  );
  assert.equal(
    v3('columns', 'create', {
      ...cols,
      names: {...wire.fields(cols.names), amount: 'Amount'},
    }),
    'bad_field',
    'only the columns its amounts need'
  );
  assert.equal(
    v3('columns', 'create', {
      ...cols,
      names: {...wire.fields(cols.names), balance: 'Balance'},
    }),
    'bad_field'
  );
  assert.equal(
    v3('columns', 'create', {...cols, names: {out: 'Out', in: 'In'}}),
    'missing_field',
    "the date's column"
  );
  assert.equal(
    v3('columns', 'create', {...cols, date_format: 'd/m/y'}),
    'bad_field'
  );
  assert.equal(
    v3('columns', 'create', {...cols, account: H_CARD}),
    'already_set',
    'one per account'
  );
  assert.equal(v3('columns', 'create', {...cols, account: LOAN}), 'bad_field');
  assert.equal(v3('columns', 'create', {...cols, account: GONE}), 'no_account');
  assert.equal(
    v3('columns', 'update', {date_format: 'mdy'}, whole(cols)),
    null,
    'the bank changed its file'
  );
  assert.equal(
    v3('columns', 'update', {account: CASH}, whole(cols)),
    'fixed_field'
  );
  assert.equal(v3('columns', 'delete', {}, whole(cols)), 'not_deletable');
});

test("the stickers switch: the user's own, on their personal workspace's record, from version 13", () => {
  const personal = whole({currency: 'INR'});
  assert.equal(
    v3('workspace', 'update', {stickers: false}, personal, ctx(), 13, WS),
    null
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {stickers: true},
      whole({currency: 'INR', stickers: false}),
      ctx(),
      13,
      WS
    ),
    null,
    'back on'
  );
  assert.equal(
    v3('workspace', 'update', {stickers: 'off'}, personal, ctx(), 13, WS),
    'bad_field'
  );
  assert.equal(
    v3('workspace', 'update', {stickers: false}, personal, ctx(), 12, WS),
    'bad_field',
    "an older app's"
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {stickers: false},
      whole({name: 'Home', currency: 'INR'}),
      ctx(),
      13,
      WS
    ),
    'bad_field',
    "not a household's"
  );
});

test("version 14: a leftover's account owes nothing; a bank's files can mark decimals with a comma (review C.1.5, A.14)", () => {
  const nov: Fields = {month: '2026-12-01', account: acct(29)};
  assert.equal(
    v3('leftover', 'create', nov),
    'bad_field',
    'an account marked owed'
  );
  assert.equal(
    v3('leftover', 'create', nov, none, ctx(), 13),
    null,
    'allowed before version 14'
  );
  const cols: Fields = {
    account: SAV,
    amounts: 'signed',
    names: {date: 'Datum', amount: 'Betrag'},
    date_format: 'dmy',
  };
  assert.equal(v3('columns', 'create', {...cols, decimal: 'comma'}), null);
  assert.equal(v3('columns', 'create', {...cols, decimal: ','}), 'bad_field');
  assert.equal(
    v3('columns', 'create', {...cols, decimal: 'comma'}, none, ctx(), 13),
    'bad_field',
    "an older app's"
  );
});

test('version 14: what long-term money accounts hold, same-day entries in log order (review A.4)', () => {
  const HEAD = acct(40);
  const heads = new Map([[40, {kind: 'target', currency: 'INR'} as Fields]]);
  /**
   * Find the fields of a head that this test knows.
   *
   * @param id - The ID of the head.
   * @returns The fields, or undefined if the test does not know the head.
   */
  const head = (id: Uint8Array) => heads.get(id[0]);
  const items: Array<{type: string; fields: Fields; seq: number}> = [
    {type: 'held', fields: {head: HEAD, account: SAV, amount: 10000}, seq: 1},
    {
      type: 'transfer',
      fields: {
        head: HEAD,
        from: SAV,
        to: CASH,
        amount: 15000,
        date: '2026-12-05',
      },
      seq: 3,
    },
    {
      type: 'refund',
      fields: {head: HEAD, account: SAV, amount: 5000, date: '2026-12-05'},
      seq: 2,
    },
  ];
  /**
   * Find what Savings holds for HEAD with a version of the rules.
   *
   * @param rules - The version of the rules.
   * @returns The amount, or undefined if Savings holds nothing for the head.
   */
  const held = (rules: number) =>
    foldHoldings(items, accountFields, head, rules).get(
      Array.from(SAV, x => x.toString(16).padStart(2, '0')).join('') +
        '28'.repeat(16)
    );
  assert.equal(
    held(14),
    0,
    'the refund (seq 2) first: 150 held, all of it moved'
  );
  assert.equal(
    held(13),
    5000,
    'before version 14, transfers before refunds on a day'
  );
});

/**
 * Make a record that is deleted, as the rules see it.
 *
 * @param f - The fields of the record.
 * @returns The record.
 */
function deletedRecord(f: Fields) {
  return {exists: true, deleted: true, fields: f};
}

test('restoring (version 15): a deleted record comes back as it was, checked as if it were new', () => {
  assert.equal(v3('spend', 'restore', {}, deletedRecord(spend)), null);
  assert.equal(
    v3('spend', 'restore', {}, deletedRecord({...spend, head: acct(52)})),
    'no_head',
    'its budget head is gone'
  );
  assert.equal(
    v3('spend', 'restore', {}, deletedRecord({...spend, account: acct(4)})),
    'account_closed',
    'its account is closed'
  );
  assert.equal(v3('spend', 'restore', {}, whole(spend)), 'not_deleted');
  assert.equal(v3('spend', 'restore', {}, none), 'no_such_entity');
  assert.equal(
    v3('spend', 'restore', {amount: 1}, deletedRecord(spend)),
    'bad_field',
    'as it was: no fields'
  );
  assert.equal(
    v3('spend', 'restore', {}, deletedRecord(spend), ctx(), 14),
    'not_restorable',
    'not before version 15'
  );
  assert.equal(
    v3('account', 'restore', {}, deletedRecord({name: 'Old'})),
    'not_restorable',
    "accounts aren't"
  );
  assert.equal(
    v3('group', 'restore', {}, deletedRecord({name: 'Old', colour: 'neutral'})),
    null
  );
  assert.equal(
    v3(
      'head',
      'restore',
      {from: '2027-01-01'},
      deletedRecord({...groceries, group: acct(41)})
    ),
    'no_group',
    'its group first'
  );
  assert.equal(
    v3('head', 'restore', {from: '2027-01-01'}, deletedRecord(groceries)),
    null,
    'a head starts again from a later day'
  );
  assert.equal(
    v3('head', 'restore', {}, deletedRecord(groceries)),
    'missing_field'
  );
  assert.equal(
    v3('head', 'restore', {from: '2026-12-16'}, deletedRecord(groceries)),
    'bad_field',
    'not from its old day or before'
  );
  assert.equal(
    v3(
      'head',
      'restore',
      {from: '2027-01-01', name: 'X'},
      deletedRecord(groceries)
    ),
    'bad_field',
    'nothing else'
  );
  assert.equal(
    v3('spend', 'restore', {from: '2027-01-01'}, deletedRecord(spend)),
    'bad_field',
    'only a head takes a day'
  );
  const target: Fields = {
    name: 'Trip',
    group: FOOD,
    currency: 'INR',
    minor: 2,
    kind: 'target',
    target: 100000,
    by: '2026-12-31',
    refill: true,
    from: '2026-12-16',
  };
  assert.equal(
    v3('head', 'restore', {from: '2027-01-01'}, deletedRecord(target)),
    'bad_field',
    'a target whose month would be before its new first'
  );
  const answered = {
    ...target,
    by: '2027-06-30',
    choices: [{month: '2026-12-01', choice: 'pause'}],
  };
  assert.equal(
    v3('head', 'restore', {from: '2027-01-01'}, deletedRecord(answered)),
    null,
    'its answers were checked when they came'
  );
});

// --- version 16: debts between members, and their settlings ---

/**
 * Make the context for the writer of a debt, who is an earner if `earner` is
 * true.
 *
 * @param author - The user who writes the debt.
 * @param earner - True if the writer is an earner.
 * @returns The context.
 */
function debtWriter(author: Uint8Array | null, earner = false) {
  return {
    ...ctx(),
    author,
    isEarner: (u: Uint8Array) => earner && !!author && u[0] === author[0],
  };
}

test('a debt (16): two current members, recorded by whoever writes it; its parties, its recorder or an earner change it', () => {
  const d: Fields = {
    paid_by: PARTNER,
    paid_for: ME,
    amount: 75000,
    currency: 'INR',
    minor: 2,
    date: '2026-12-03',
    note: 'Concert tickets',
    recorded_by: PARTNER,
  };
  assert.equal(v3('debt', 'create', d, none, debtWriter(PARTNER)), null);
  assert.equal(
    v3('debt', 'create', d, none, debtWriter(PARTNER), 15),
    'unknown_entity_type'
  );
  assert.equal(
    v3('debt', 'create', d, none, debtWriter(ME)),
    'bad_field',
    'recorded by whoever writes it'
  );
  assert.equal(
    v3('debt', 'create', {...d, recorded_by: ME}, none, debtWriter(ME)),
    null,
    'either of them may record it'
  );
  assert.equal(
    v3('debt', 'create', {...d, paid_for: PARTNER}, none, debtWriter(PARTNER)),
    'same_member'
  );
  assert.equal(
    v3('debt', 'create', {...d, paid_for: LEFT}, none, debtWriter(PARTNER)),
    'not_member',
    "not someone who's left (7a)"
  );
  const third = acct(13);
  const three = {
    ...debtWriter(third),
    /**
     * Find if a user is me, Partner or the third member.
     *
     * @param u - The ID of the user.
     * @returns True if the user is one of the three.
     */
    isMember: (u: Uint8Array) => [ME[0], PARTNER[0], third[0]].includes(u[0]),
  };
  assert.equal(
    v3('debt', 'create', {...d, recorded_by: third}, none, three),
    null,
    'anyone may record one between any two members (10a)'
  );
  assert.equal(
    v3(
      'debt',
      'update',
      {amount: 1},
      whole({...d, recorded_by: acct(14)}),
      three
    ),
    'not_allowed',
    'but only its people, its recorder or an earner change it'
  );
  const {recorded_by: _, ...unrecorded} = d;
  assert.equal(
    v3('debt', 'create', unrecorded, none, debtWriter(PARTNER)),
    'missing_field'
  );
  assert.equal(
    v3('debt', 'update', {amount: 80000}, whole(d), debtWriter(ME)),
    null,
    'the one who owes may change it (5a)'
  );
  assert.equal(
    v3('debt', 'update', {paid_for: LEFT}, whole(d), debtWriter(ME)),
    'fixed_field',
    "its people don't change"
  );
  assert.equal(
    v3('debt', 'delete', {}, whole({...d, paid_for: LEFT}), debtWriter(ME)),
    'not_allowed',
    'nobody it names'
  );
  assert.equal(
    v3(
      'debt',
      'delete',
      {},
      whole({...d, paid_for: LEFT}),
      debtWriter(ME, true)
    ),
    null,
    'an earner may'
  );
  assert.equal(
    v3(
      'debt',
      'restore',
      {},
      {exists: true, deleted: true, fields: d},
      debtWriter(ME)
    ),
    null,
    'a restore keeps who recorded it (8a)'
  );
});

/**
 * Make the context for the writer of a settling, who is an earner or not.
 *
 * @param author - The user who writes the settling.
 * @param earner - True if the writer is an earner.
 * @returns The context.
 */
function settlingWriter(author: Uint8Array, earner = false) {
  return {...ctx(), author, isEarner: () => earner};
}

test('a settling (16): by one of its two or an earner, and as much as the transfer it names moved, in its currency', () => {
  const s: Fields = {
    paid_by: ME,
    paid_to: PARTNER,
    amount: 150000,
    currency: 'INR',
    minor: 2,
    date: '2026-12-13',
    recorded_by: ME,
  };
  assert.equal(
    v3('settle', 'create', s, none, settlingWriter(ME)),
    null,
    'outside ironbank'
  );
  assert.equal(
    v3('settle', 'create', {...s, paid_to: LEFT}, none, settlingWriter(ME)),
    null,
    "with someone who's left, too (7a)"
  );
  assert.equal(
    v3(
      'settle',
      'create',
      {...s, paid_by: PARTNER, paid_to: LEFT, recorded_by: ME},
      none,
      settlingWriter(ME)
    ),
    'not_allowed',
    'not for others (4a)'
  );
  assert.equal(
    v3(
      'settle',
      'create',
      {...s, paid_by: PARTNER, paid_to: LEFT, recorded_by: ME},
      none,
      settlingWriter(ME, true)
    ),
    null,
    'an earner may'
  );
  assert.equal(
    v3('settle', 'create', {...s, transfer: acct(8)}, none, settlingWriter(ME)),
    null,
    'the transfer from savings to cash'
  );
  assert.equal(
    v3(
      'settle',
      'create',
      {...s, transfer: acct(8), amount: 1},
      none,
      settlingWriter(ME)
    ),
    'bad_field',
    'as much as it moved'
  );
  assert.equal(
    v3(
      'settle',
      'create',
      {...s, transfer: acct(8), currency: 'USD'},
      none,
      settlingWriter(ME)
    ),
    'bad_field'
  );
  assert.equal(
    v3('settle', 'create', {...s, transfer: acct(9)}, none, settlingWriter(ME)),
    'no_transfer',
    "income isn't a transfer"
  );
});

test('a transfer a settling names (16) keeps its money and accounts until the settling goes', () => {
  const named = {
    ...ctx(),
    /**
     * Find if a settle entry names a transfer.
     *
     * @param t - The ID of the transfer.
     * @returns True for transfer 8 only.
     */
    settles: (t: Uint8Array) => t[0] === 8,
  };
  const t = ENTRIES.get(8)!.fields;
  assert.equal(
    v3(
      'transfer',
      'delete',
      {},
      whole(t),
      named,
      RULES_VERSION,
      '08'.repeat(16)
    ),
    'settles_debt'
  );
  assert.equal(
    v3(
      'transfer',
      'update',
      {amount: 1},
      whole(t),
      named,
      RULES_VERSION,
      '08'.repeat(16)
    ),
    'settles_debt'
  );
  assert.equal(
    v3(
      'transfer',
      'update',
      {note: 'Paid back'},
      whole(t),
      named,
      RULES_VERSION,
      '08'.repeat(16)
    ),
    null,
    'its note may change'
  );
  assert.equal(
    v3('transfer', 'delete', {}, whole(t), named, 15, '08'.repeat(16)),
    'settles_debt',
    'whatever version the change carries'
  );
});

// --- version 17: rules that repeat, and what they make ---

/**
 * Write bytes as hex.
 *
 * @param b - The bytes.
 * @returns The hex.
 */
const hexOf = (b: Uint8Array) =>
  Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

test('a rule (17): what it posts is a valid entry of its kind; how often is fixed; one-offs, its end and its zone change', () => {
  const {date: _d, ...entry} = spend;
  const r: Fields = {
    kind: 'spend',
    entry,
    every: 1,
    unit: 'm',
    start: '2027-01-13',
    weekends: 'keep',
    ask: false,
    tz: 'Asia/Kolkata',
  };
  const viewer = {
    ...ctx(),
    author: ME,
    /**
     * Refuse each type to each member.
     *
     * @returns false.
     */
    may: () => false,
  };
  assert.equal(v3('rule', 'create', r), null);
  assert.equal(v3('rule', 'create', r, none, ctx(), 16), 'unknown_entity_type');
  assert.equal(
    v3('rule', 'create', r, none, viewer),
    'not_allowed',
    'only whoever may add that kind (2a)'
  );
  assert.equal(
    v3('rule', 'create', {...r, kind: 'refund'}),
    'bad_field',
    "refunds don't repeat"
  );
  assert.equal(
    v3('rule', 'create', {...r, entry: {...entry, head: GONE_HEAD}}),
    'no_head',
    'checked as the entry it posts'
  );
  assert.equal(
    v3('rule', 'create', {...r, entry: {...entry, import: acct(70)}}),
    'bad_field'
  );
  const {every: _e, ...noEvery} = r;
  assert.equal(v3('rule', 'create', noEvery), 'missing_field');
  assert.equal(
    v3('rule', 'create', {...r, unit: 'w', last_day: true}),
    'bad_field',
    'the last day is for months and years'
  );
  assert.equal(
    v3('rule', 'create', {...r, last_day: true}),
    'bad_field',
    'version 27: the last day only from one (review A.23)'
  );
  assert.equal(
    v3('rule', 'create', {...r, last_day: true}, none, ctx(), 26),
    null,
    'older changes keep their verdict'
  );
  assert.equal(
    v3('rule', 'create', {...r, start: '2027-01-31', last_day: true}),
    null
  );
  const was = {...there, fields: r};
  assert.equal(
    v3('rule', 'update', {every: 2}, was),
    'fixed_field',
    'a change from now on is a new rule (answer 1)'
  );
  assert.equal(v3('rule', 'update', {ends: '2027-03-01'}, was), null);
  assert.equal(v3('rule', 'update', {ends: '2026-12-01'}, was), 'bad_field');
  assert.equal(
    v3(
      'rule',
      'update',
      {
        once: [
          {due: '2027-02-13', skip: true},
          {due: '2027-03-13', fields: {amount: 1}},
        ],
      },
      was
    ),
    null,
    'one-offs (4a)'
  );
  assert.equal(
    v3('rule', 'update', {once: [{due: '2027-02-14', skip: true}]}, was),
    'bad_field',
    "a date it doesn't make"
  );
  assert.equal(
    v3(
      'rule',
      'update',
      {once: [{due: '2027-02-13', fields: {head: FOOD}}]},
      was
    ),
    'bad_field',
    'only amounts, the day and the note'
  );
  const emiRule: Fields = {
    kind: 'emi',
    entry: {loan: acct(25), account: SAV, head: GROCERIES},
    start: '2026-02-05',
    weekends: 'keep',
    ask: true,
    tz: 'UTC',
  };
  assert.equal(v3('rule', 'create', emiRule), null);
  assert.equal(
    v3('rule', 'create', {...emiRule, ask: false}),
    'bad_field',
    'an EMI rule asks first (7b)'
  );
  assert.equal(
    v3('rule', 'create', {...emiRule, entry: {loan: acct(27), account: SAV}}),
    'bad_field',
    'a loan with a schedule'
  );
});

test('an occurrence (17): the entry its rule makes that day, under the ID from both; stale copies count for nothing (3a)', () => {
  const {date: _d, ...entry} = spend;
  const R = acct(80);
  const rule: Fields = {
    kind: 'spend',
    entry,
    every: 1,
    unit: 'm',
    start: '2027-01-13',
    weekends: 'after',
    ask: false,
    tz: 'UTC',
  };
  const base = ctx();
  /**
   * Make a context with rule 80 and an occurrence that waits for a yes.
   *
   * @param r - The fields of rule 80, or null if there is no rule.
   * @param deleted - True if the rule is deleted.
   * @param due - The occurrence that waits for a yes, or null if there is none.
   * @returns The context.
   */
  const c = (r: Fields | null, deleted = false, due: Fields | null = null) => ({
    ...base,
    rule: (id: Uint8Array) => (r && id[0] === 80 ? {fields: r, deleted} : null),
    due: () => due,
  });
  /**
   * Make the ID of an occurrence of rule R.
   *
   * @param due - The due date of the occurrence.
   * @param tag - "entry" for the entry, or "due" for the occurrence that waits.
   * @returns The ID.
   */
  const idFor = (due: string, tag: 'entry' | 'due' = 'entry') =>
    base.occurrenceId(R, due, tag);
  /**
   * Make an occurrence of rule R: a spend and its ID.
   *
   * @param due - The due date of the occurrence.
   * @param day - The date of the spend.
   * @param extra - Other fields of the spend.
   * @returns The fields of the spend, and its ID.
   */
  const occ = (due: string, day: string, extra: Fields = {}) =>
    [
      {...spend, date: day, rule: R, rule_due: due, ...extra},
      idFor(due),
    ] as const;
  /**
   * Check the creation of an occurrence.
   *
   * @param o - The fields of the occurrence, and its ID.
   * @param cx - The context.
   * @param rules - The version of the rules.
   * @returns The code of the problem, or null if there is no problem.
   */
  const run = (
    o: readonly [Fields, Uint8Array],
    cx: Context,
    rules = RULES_VERSION
  ) => v3('spend', 'create', o[0], none, cx, rules, hexOf(o[1]));
  assert.equal(
    run(occ('2027-02-13', '2027-02-15'), c(rule)),
    null,
    'a Saturday, moved to the Monday after'
  );
  assert.equal(run(occ('2027-02-13', '2027-02-13'), c(rule)), 'not_as_rule');
  assert.equal(
    run(occ('2027-02-13', '2027-02-15', {amount: 1}), c(rule)),
    'not_as_rule'
  );
  assert.equal(
    run(occ('2027-02-14', '2027-02-15'), c(rule)),
    'not_due',
    "a date it doesn't make"
  );
  assert.equal(
    v3('spend', 'create', occ('2027-02-13', '2027-02-15')[0], none, c(rule)),
    'wrong_entity_id',
    'only under its derived ID'
  );
  assert.equal(
    run(occ('2027-02-13', '2027-02-15'), c({...rule, ends: '2027-02-01'})),
    'not_due',
    'a stopped rule'
  );
  assert.equal(run(occ('2027-02-13', '2027-02-15'), c(rule, true)), 'no_rule');
  assert.equal(
    run(
      occ('2027-02-13', '2027-02-15'),
      c({...rule, once: [{due: '2027-02-13', skip: true}]})
    ),
    'skipped'
  );
  const changed = {
    ...rule,
    once: [{due: '2027-02-13', fields: {amount: 99, date: '2027-02-12'}}],
  };
  assert.equal(
    run(occ('2027-02-13', '2027-02-15'), c(changed)),
    'not_as_rule',
    'the copy queued before the one-off'
  );
  assert.equal(
    run(occ('2027-02-13', '2027-02-12', {amount: 99}), c(changed)),
    null,
    'the one queued after it'
  );
  assert.equal(
    run(occ('2027-02-13', '2027-02-15'), c(rule), 16),
    'bad_field',
    'no such fields before 17'
  );
  const ask = {...rule, ask: true};
  assert.equal(
    run(occ('2027-02-13', '2027-02-15', {amount: 7}), c(ask)),
    'not_due',
    "asked first: only once it's waiting"
  );
  assert.equal(
    run(
      occ('2027-02-13', '2027-02-15', {amount: 7}),
      c(ask, false, {rule: R, rule_due: '2027-02-13'})
    ),
    null,
    'with whatever was confirmed'
  );
  assert.equal(
    run(
      occ('2027-02-13', '2027-02-15'),
      c(ask, false, {rule: R, rule_due: '2027-02-13', skipped: true})
    ),
    'skipped'
  );
  assert.equal(
    run(occ('2027-01-13', '2027-01-13', {amount: 7}), c(ask)),
    null,
    'its first, added with the rule'
  );
  const due = {rule: R, rule_due: '2027-02-13'};
  assert.equal(
    v3(
      'due',
      'create',
      due,
      none,
      c(ask),
      RULES_VERSION,
      hexOf(idFor('2027-02-13', 'due'))
    ),
    null
  );
  assert.equal(
    v3(
      'due',
      'create',
      due,
      none,
      c(rule),
      RULES_VERSION,
      hexOf(idFor('2027-02-13', 'due'))
    ),
    'bad_field',
    'only for a rule that asks'
  );
  assert.equal(
    v3(
      'due',
      'create',
      {...due, rule_due: '2027-02-14'},
      none,
      c(ask),
      RULES_VERSION,
      hexOf(idFor('2027-02-14', 'due'))
    ),
    'not_due'
  );
  assert.equal(
    v3('due', 'update', {skipped: true}, {...there, fields: due}, c(ask)),
    null
  );
});

// --- version 18: reminders ---

test("reminder settings (18): your time and the kinds turned off, on your personal workspace's record only", () => {
  const personal = whole({currency: 'INR'});
  assert.equal(
    v3(
      'workspace',
      'update',
      {remind_at: '07:30', remind_off: ['day_before']},
      personal,
      ctx(),
      18,
      WS
    ),
    null
  );
  assert.equal(
    v3('workspace', 'update', {remind_at: '7:30'}, personal, ctx(), 18, WS),
    'bad_field'
  );
  assert.equal(
    v3('workspace', 'update', {remind_at: '24:00'}, personal, ctx(), 18, WS),
    'bad_field'
  );
  assert.equal(
    v3('workspace', 'update', {remind_off: ['cards']}, personal, ctx(), 18, WS),
    'bad_field',
    'cards come with their dates (9b)'
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {remind_off: ['emi', 'emi']},
      personal,
      ctx(),
      18,
      WS
    ),
    'bad_field'
  );
  assert.equal(
    v3('workspace', 'update', {remind_off: []}, personal, ctx(), 18, WS),
    null,
    'all back on'
  );
  assert.equal(
    v3('workspace', 'update', {remind_at: '07:30'}, personal, ctx(), 17, WS),
    'bad_field',
    "an older app's"
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {remind_at: '07:30'},
      whole({name: 'Home', currency: 'INR'}),
      ctx(),
      18,
      WS
    ),
    'bad_field',
    "not a household's"
  );
});

// --- version 19: the dates of cards ---

test("a card's days (19): both or neither, only on a card", () => {
  const card = {...account, type: 'card', opening: 0};
  assert.equal(
    check('account', 'create', {...card, statement_day: 15, due_day: 5}),
    null
  );
  assert.equal(
    check(
      'account',
      'update',
      {statement_day: 31, due_day: 30},
      {...there, fields: card}
    ),
    null
  );
  assert.equal(
    check('account', 'create', {...card, statement_day: 15}),
    'missing_field'
  );
  assert.equal(
    check('account', 'create', {...card, statement_day: 0, due_day: 5}),
    'bad_field'
  );
  assert.equal(
    check('account', 'create', {...card, statement_day: 32, due_day: 5}),
    'bad_field'
  );
  assert.equal(
    check('account', 'create', {...account, statement_day: 15, due_day: 5}),
    'bad_field',
    'not on savings'
  );
  assert.equal(
    check(
      'account',
      'update',
      {type: 'savings'},
      {...there, fields: {...card, statement_day: 15, due_day: 5}}
    ),
    'bad_field',
    'a card with days stays a card'
  );
  assert.equal(
    check(
      'account',
      'create',
      {...card, statement_day: 15, due_day: 5},
      none,
      18
    ),
    'bad_field',
    "an older app's"
  );
});

/**
 * Make the ID of the statement of card 40 on a date, in hex.
 *
 * @param date - The date of the statement.
 * @returns The ID.
 */
function statementId(date: string): string {
  return Buffer.from(
    Uint8Array.from({length: 16}, (slot, i) =>
      i === 0 ? 40 : i === 1 ? +date.slice(5, 7) : 0
    )
  ).toString('hex');
}

test("a card's statement (19, 2b): one per card and statement date, its minimum typed (0: none)", () => {
  const STATEMENT_CARD = new Uint8Array(16).fill(40);
  /**
   * Make the fields of a statement of card 40.
   *
   * @param date - The date of the statement.
   * @param more - Other fields of the statement.
   * @returns The fields.
   */
  const st = (date: string, more: Fields = {}) => ({
    account: STATEMENT_CARD,
    date,
    minimum: 120000,
    ...more,
  });
  assert.equal(
    v3(
      'statement',
      'create',
      st('2026-12-15'),
      none,
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    null
  );
  assert.equal(
    v3(
      'statement',
      'create',
      st('2026-12-15', {minimum: 0}),
      none,
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    null,
    'none typed'
  );
  assert.equal(
    v3('statement', 'create', st('2026-12-15'), none, ctx(), 19, ID),
    'wrong_entity_id'
  );
  assert.equal(
    v3(
      'statement',
      'create',
      st('2026-12-14'),
      none,
      ctx(),
      19,
      statementId('2026-12-14')
    ),
    'not_due',
    'not its statement day'
  );
  assert.equal(
    v3(
      'statement',
      'create',
      {...st('2026-12-15'), account: acct(24)},
      none,
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    'bad_field',
    'a card without days'
  );
  assert.equal(
    v3(
      'statement',
      'create',
      {...st('2026-12-15'), account: SAV},
      none,
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    'bad_field'
  );
  assert.equal(
    v3(
      'statement',
      'update',
      {minimum: 150000},
      {...there, fields: st('2026-12-15')},
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    null,
    'typed again'
  );
  assert.equal(
    v3(
      'statement',
      'update',
      {date: '2027-01-15'},
      {...there, fields: st('2026-12-15')},
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    'fixed_field'
  );
  assert.equal(
    v3(
      'statement',
      'delete',
      {},
      {...there, fields: st('2026-12-15')},
      ctx(),
      19,
      statementId('2026-12-15')
    ),
    'not_deletable'
  );
  assert.equal(
    v3(
      'statement',
      'create',
      st('2026-12-15'),
      none,
      ctx(),
      18,
      statementId('2026-12-15')
    ),
    'unknown_entity_type'
  );
});

test("reminder kinds (19): cards' can be turned off from version 19", () => {
  const personal = whole({currency: 'INR'});
  assert.equal(
    v3('workspace', 'update', {remind_off: ['card']}, personal, ctx(), 19, WS),
    null
  );
  assert.equal(
    v3('workspace', 'update', {remind_off: ['card']}, personal, ctx(), 18, WS),
    'bad_field'
  );
});

test("a draft's head stopping (version 21): merged into a live head in its currency, split by parts adding up, or closed", () => {
  const plan = whole({draft: acct(60), head: acct(50)});
  /**
   * Check an update to the stop of the plan of a head in a draft.
   *
   * @param stop - The `stop` field.
   * @param rules - The version of the rules.
   * @returns The code of the problem, or null if there is no problem.
   */
  const at = (stop: Fields, rules = RULES_VERSION) =>
    v3('draft_head', 'update', {stop}, plan, ctx(), rules, '35'.repeat(16));
  /**
   * Make the list of heads that a stop goes into, with their parts.
   *
   * @param xs - The first byte of the ID of each head, and its part.
   * @returns The list.
   */
  const into = (...xs: Array<[number, number]>) =>
    xs.map(([h, part]) => ({head: acct(h), part}));
  assert.equal(at({how: 'merge', into: into([53, 10000])}), null);
  assert.equal(at({how: 'split', into: into([53, 3000], [55, 7000])}), null);
  assert.equal(at({how: 'close'}), null);
  assert.equal(at({}), null, 'none: back as live');
  assert.equal(
    at({how: 'split', into: into([53, 3000], [55, 6000])}),
    'bad_field',
    'parts must add up'
  );
  assert.equal(
    at({how: 'merge', into: into([53, 5000], [55, 5000])}),
    'bad_field',
    'a merge has one head'
  );
  assert.equal(
    at({how: 'merge', into: into([51, 10000])}),
    'bad_field',
    'another currency'
  );
  assert.equal(
    at({how: 'merge', into: into([50, 10000])}),
    'no_head',
    'not itself'
  );
  assert.equal(
    at({how: 'merge', into: into([52, 10000])}),
    'no_head',
    'a deleted head'
  );
  assert.equal(
    at({how: 'merge', into: into([54, 10000])}),
    'no_head',
    'a Home head'
  );
  assert.equal(at({how: 'close'}, 20), 'bad_field', 'not before version 21');
  assert.equal(
    v3(
      'draft_head',
      'update',
      {paused: true},
      plan,
      ctx(),
      RULES_VERSION,
      '35'.repeat(16)
    ),
    null
  );
});

test('a what-if scenario (version 22): heads, groups and accounts, each an amount, a part or the rest, once each', () => {
  /**
   * Check the creation of a what-if scenario.
   *
   * @param places - The places of the scenario.
   * @param rules - The version of the rules.
   * @returns The code of the problem, or null if there is no problem.
   */
  const at = (places: Fields[], rules = RULES_VERSION) =>
    v3(
      'scenario',
      'create',
      {name: 'Bigger savings', income: 20000000, places},
      none,
      ctx(),
      rules
    );
  assert.equal(
    at([
      {head: acct(50), amount: 1200000},
      {group: acct(40), part: 3000},
      {account: acct(1), rest: true},
    ]),
    null
  );
  assert.equal(at([]), null, 'nothing placed yet');
  assert.equal(
    at([
      {head: acct(50), amount: 1},
      {head: acct(50), part: 10},
    ]),
    'bad_field',
    'a place once'
  );
  assert.equal(
    at([
      {head: acct(50), rest: true},
      {account: acct(1), rest: true},
    ]),
    'bad_field',
    'the rest goes to one place'
  );
  assert.equal(
    at([{head: acct(50), amount: 1, part: 10}]),
    'bad_field',
    'an amount or a part, not both'
  );
  assert.equal(
    at([{head: acct(50), group: acct(40), amount: 1}]),
    'bad_field',
    'one place each'
  );
  assert.equal(
    at([{group: acct(40), part: 10001}]),
    'bad_field',
    'a part up to the whole'
  );
  assert.equal(at([{head: acct(52), amount: 1}]), 'no_head', 'a deleted head');
  assert.equal(at([{head: acct(54), amount: 1}]), 'no_head', 'a Home head');
  assert.equal(
    at([{group: acct(41), amount: 1}]),
    'no_group',
    'a deleted group'
  );
  assert.equal(at([{account: acct(9), amount: 1}]), 'no_account');
  assert.equal(at([], 21), 'unknown_entity_type', 'not before version 22');
  assert.equal(
    v3('scenario', 'delete', {}, whole({name: 'x', income: 0, places: []})),
    null,
    'deletable'
  );
});

/**
 * Check an update to the month's day of the workspace.
 *
 * @param f - The fields that the update changes.
 * @param now - The fields of the record now, in addition to its name and
 *   currency.
 * @param rules - The version of the rules.
 * @returns The code of the problem, or null if there is no problem.
 */
function monthDayUpdate(
  f: Fields,
  now: Fields = {month_day: 1},
  rules = RULES_VERSION
) {
  return contentProblem(
    WS,
    'workspace',
    WS,
    'update',
    f,
    {...there, fields: {name: 'Home', currency: 'INR', ...now}},
    rules,
    ctx()
  );
}

test("the month's day from a month on, and months started early (version 23)", () => {
  assert.equal(
    monthDayUpdate({days: [{from: '2027-02', rule: 'last_working'}]}),
    null
  );
  assert.equal(
    monthDayUpdate({
      days: [
        {from: '2027-02', day: 25},
        {from: '2027-06', rule: 'last_working'},
      ],
    }),
    null
  );
  assert.equal(
    monthDayUpdate({
      days: [
        {from: '2027-06', day: 25},
        {from: '2027-02', day: 5},
      ],
    }),
    'bad_field',
    'oldest first'
  );
  assert.equal(
    monthDayUpdate({days: [{from: '2027-02', day: 32}]}),
    'bad_field'
  );
  assert.equal(
    monthDayUpdate({days: [{from: '2027-02', day: 5, rule: 'last_working'}]}),
    'bad_field',
    'a day or the rule'
  );
  assert.equal(
    monthDayUpdate({days: [{from: '2027-13', day: 5}]}),
    'bad_field'
  );
  assert.equal(
    monthDayUpdate({early: [{month: '2027-01', on: '2026-12-27'}]}),
    null
  );
  assert.equal(
    monthDayUpdate({early: [{month: '2027-01', on: '2026-12-20'}]}),
    'bad_field',
    'up to 7 days early'
  );
  assert.equal(monthDayUpdate({early: []}), null, 'undone');
  assert.equal(
    monthDayUpdate({days: [{from: '2027-02', day: 5}]}, {}),
    'missing_field',
    'after the day is set'
  );
  assert.equal(
    monthDayUpdate({days: [{from: '2027-02', day: 5}]}, {month_day: 1}, 22),
    'bad_field',
    'not before version 23'
  );
});

// --- version 24 (step 6, part 2) ---
// Tags, the amount in the main currency of a spend and of a transfer, and
// saved views.

test('version 24: tags on spends, refunds, transfers and income, lower-case words joined by hyphens, 50 characters and 30 an entry', () => {
  const tagged = {...spend, tags: ['diwali', 'monthly-shop', 'दिवाली', '2026']};
  for (const type of ['spend', 'refund'])
    assert.equal(v3(type, 'create', tagged), null, type);
  assert.equal(
    v3('transfer', 'create', {
      from: SAV,
      to: CASH,
      amount: 150000,
      date: '2026-12-13',
      tags: ['atm'],
    }),
    null
  );
  assert.equal(
    v3('income', 'create', {
      account: SAV,
      amount: 31200,
      kind: 'interest',
      whose: ME,
      date: '2026-12-11',
      tags: ['fd'],
    }),
    null
  );
  for (const bad of [
    ['Diwali'],
    ['two words'],
    ['-x'],
    ['x-'],
    ['a--b'],
    ['#x'],
    ['x', 'x'],
    ['x'.repeat(51)],
    Array.from({length: 31}, (slot, i) => `t${i}`),
    'x',
  ]) {
    assert.equal(
      v3('spend', 'create', {...spend, tags: bad}),
      'bad_field',
      JSON.stringify(bad)
    );
  }
  assert.equal(
    v3('spend', 'create', {...spend, tags: ['x'.repeat(50)]}),
    null,
    '50 characters'
  );
  assert.equal(
    v3('spend', 'create', {
      ...spend,
      tags: Array.from({length: 30}, (slot, i) => `t${i}`),
    }),
    null,
    '30 tags'
  );
  assert.equal(
    v3('spend', 'create', tagged, none, ctx(), 23),
    'bad_field',
    'version 23 knows no tags'
  );
  assert.equal(
    v3('spend', 'update', {tags: []}, whole(tagged)),
    null,
    'all taken off'
  );
  // From before version 24, with no main amount.
  const old = {...spend, account: TRAVEL, amount: 4200, amount_head: 352000};
  assert.equal(
    v3('spend', 'update', {tags: ['trip']}, whole(old)),
    null,
    'tagging an old one asks nothing more'
  );
  assert.equal(v3('spend', 'update', {note: 'Duty free'}, whole(old)), null);
});

test('version 24: a spend or refund from an account not in the main currency says what it is in it (15b)', () => {
  // Dollars on a rupee head.
  const usd = {...spend, account: TRAVEL, amount: 4200, amount_head: 352000};
  for (const type of ['spend', 'refund']) {
    assert.equal(v3(type, 'create', usd), 'missing_field', type);
    assert.equal(
      v3(type, 'create', {...usd, amount_main: 352000}),
      null,
      `${type}: the head's amount`
    );
    assert.equal(
      v3(type, 'create', {...usd, amount_main: 350000}),
      'bad_field',
      `${type}: the head is in rupees, so its amount`
    );
    assert.equal(
      v3(type, 'create', {...spend, account: TRAVEL, head: TRIP, amount: 4200}),
      'missing_field',
      `${type}: dollars on a dollar head`
    );
    assert.equal(
      v3(type, 'create', {
        ...spend,
        account: TRAVEL,
        head: TRIP,
        amount: 4200,
        amount_main: 352000,
      }),
      null,
      type
    );
    assert.equal(
      v3(type, 'create', {...spend, amount_main: 125000}),
      'bad_field',
      `${type}: rupees need none`
    );
  }
  assert.equal(
    v3(
      'spend',
      'update',
      {account: TRAVEL, amount: 4200, amount_head: 352000},
      whole(spend)
    ),
    'missing_field',
    'moved to a dollar account'
  );
  assert.equal(
    v3(
      'spend',
      'update',
      {account: SAV, amount: 125000, amount_head: 0, amount_main: 0},
      whole({...usd, amount_main: 352000})
    ),
    null,
    'back to rupees'
  );
  assert.equal(
    v3('spend', 'restore', {}, {exists: true, deleted: true, fields: usd}),
    null,
    'a restore comes back as it was'
  );
});

test('version 24: a transfer with neither side in the main currency says what it is in it (16a)', () => {
  const t = {from: TRAVEL, to: acct(43), amount: 20000, date: '2026-12-13'};
  assert.equal(v3('transfer', 'create', t), 'missing_field');
  assert.equal(v3('transfer', 'create', {...t, amount_main: 1680000}), null);
  assert.equal(
    v3('transfer', 'create', t, none, ctx(), 23),
    null,
    'version 23'
  );
  assert.equal(
    v3('transfer', 'create', {
      from: SAV,
      to: TRAVEL,
      amount: 1680000,
      amount_to: 20000,
      amount_main: 1680000,
      date: '2026-12-13',
    }),
    'bad_field',
    "one side in rupees: that side's amount"
  );
  assert.equal(
    v3('transfer', 'update', {note: 'Top up'}, whole(t)),
    null,
    'an old one stays as it is'
  );
  assert.equal(
    v3('transfer', 'update', {to: TRAVEL, from: acct(43)}, whole(t)),
    'missing_field',
    'its accounts change'
  );
  assert.equal(
    v3(
      'transfer',
      'create',
      {...t, import: acct(70)},
      none,
      ctx(),
      RULES_VERSION
    ),
    'bad_field',
    "an import's isn't asked (this one isn't in the import's accounts)"
  );
});

test("version 24: an import's columns may name a tags column", () => {
  const cols: Fields = {
    account: SAV,
    amounts: 'signed',
    names: {date: 'Date', amount: 'Amount', tags: 'Labels'},
    date_format: 'dmy',
  };
  assert.equal(v3('columns', 'create', cols), null);
  assert.equal(v3('columns', 'create', cols, none, ctx(), 23), 'bad_field');
});

/**
 * Make the context for the writer of a saved view, who is an earner or not.
 *
 * @param who - The user who writes the view.
 * @param earner - True if the writer is an earner.
 * @returns The context.
 */
function viewWriter(who: Uint8Array, earner = false): Context {
  return {...ctx(), author: who, isEarner: () => earner};
}

test('version 24: a saved view, who sees it, and who changes it (8, 18b)', () => {
  const view: Fields = {
    name: 'Food by tag',
    path: '/analytics/pivot',
    query: 'rows=tag&cols=quarter',
    who: 'all',
    made_by: ME,
  };
  /**
   * Check the creation of a saved view.
   *
   * @param f - The fields of the view.
   * @param c - The context.
   * @returns The code of the problem, or null if there is no problem.
   */
  const make = (f: Fields, c = viewWriter(ME)) =>
    v3('view', 'create', f, none, c);
  assert.equal(make(view), null);
  for (const path of [
    '/',
    '/analytics/wide',
    '/analytics/over',
    '/analytics/trends',
    `/analytics/trends/${'ab'.repeat(16)}`,
  ])
    assert.equal(make({...view, path}), null, path);
  assert.equal(make({...view, path: '/books'}), 'bad_field');
  assert.equal(make({...view, who: 'everyone'}), 'bad_field');
  assert.equal(
    make(view, viewWriter(PARTNER)),
    'bad_field',
    'made by whoever writes it'
  );
  assert.equal(make({...view, who: 'roles'}), 'missing_field');
  assert.equal(
    make({
      ...view,
      who: 'roles',
      roles: ['earner', 'spender', 'ab'.repeat(16)],
    }),
    null
  );
  assert.equal(make({...view, who: 'roles', roles: ['boss']}), 'bad_field');
  assert.equal(
    make({...view, roles: ['earner']}),
    'bad_field',
    'roles only for who: roles'
  );
  assert.equal(make({...view, who: 'members', members: [PARTNER]}), null);
  assert.equal(
    make({...view, who: 'members', members: [acct(99)]}),
    'not_member'
  );
  assert.equal(make({...view, who: 'me'}), null);
  assert.equal(
    v3('view', 'create', view, none, viewWriter(ME), 23),
    'unknown_entity_type'
  );
  const shared = whole(view);
  const mine = whole({...view, who: 'me'});
  assert.equal(
    v3('view', 'update', {query: 'rows=head'}, shared, viewWriter(ME)),
    null,
    'its maker'
  );
  assert.equal(
    v3('view', 'update', {query: 'rows=head'}, shared, viewWriter(PARTNER)),
    'not_allowed',
    'not an earner'
  );
  assert.equal(
    v3(
      'view',
      'update',
      {query: 'rows=head'},
      shared,
      viewWriter(PARTNER, true)
    ),
    null,
    'any earner, a shared one'
  );
  assert.equal(
    v3('view', 'delete', {}, shared, viewWriter(PARTNER, true)),
    null
  );
  assert.equal(
    v3('view', 'update', {name: 'Mine'}, mine, viewWriter(PARTNER, true)),
    'not_allowed',
    'only its maker, one only they see'
  );
  assert.equal(
    v3('view', 'update', {made_by: PARTNER}, shared, viewWriter(ME)),
    'fixed_field'
  );
  assert.equal(
    v3('view', 'update', {who: 'roles'}, shared, viewWriter(ME)),
    'missing_field'
  );
  assert.equal(
    v3(
      'view',
      'update',
      {who: 'me', roles: []},
      whole({...view, who: 'roles', roles: ['earner']}),
      viewWriter(ME)
    ),
    null,
    'roles emptied once not used'
  );
});

// --- version 25 (step 6, part 3) ---
// Exports, the snoozes of the reminder, and the settings of automated exports.

/**
 * Make the context for a record that a user writes.
 *
 * @param who - The user who writes the record.
 * @returns The context.
 */
function writtenBy(who: Uint8Array): Context {
  return {...ctx(), author: who};
}

test('version 25: an export recorded in its workspace, by whoever made it, kept as is', () => {
  const x: Fields = {kind: 'csv', day: '2026-12-23', made_by: ME};
  assert.equal(v3('export', 'create', x, none, writtenBy(ME)), null);
  for (const kind of ['json', 'db'])
    assert.equal(
      v3('export', 'create', {...x, kind}, none, writtenBy(ME)),
      null,
      kind
    );
  assert.equal(
    v3('export', 'create', {...x, kind: 'zip'}, none, writtenBy(ME)),
    'bad_field'
  );
  assert.equal(
    v3('export', 'create', x, none, writtenBy(PARTNER)),
    'bad_field',
    'made by whoever writes it'
  );
  assert.equal(
    v3('export', 'create', x, none, writtenBy(ME), 24),
    'unknown_entity_type'
  );
  assert.equal(
    v3('export', 'update', {day: '2026-12-24'}, whole(x), writtenBy(ME)),
    'fixed_field'
  );
  assert.notEqual(
    v3('export', 'delete', {}, whole(x), writtenBy(ME)),
    null,
    'never deleted'
  );
});

test("version 25: your exports, each workspace's reminder snoozed or off, and your automated exports, on your personal record only", () => {
  const personal = whole({currency: 'INR'});
  const home = acct(77);
  /**
   * Check an update to a personal workspace with version 25 of the rules.
   *
   * @param f - The fields that the update changes.
   * @returns The code of the problem, or null if there is no problem.
   */
  const ok = (f: Fields) =>
    v3('workspace', 'update', f, personal, ctx(), 25, WS);
  assert.equal(
    ok({my_exports: [{workspace: home, kind: 'csv', day: '2026-12-23'}]}),
    null
  );
  assert.equal(ok({my_exports: [{workspace: home, kind: 'csv'}]}), 'bad_field');
  assert.equal(
    ok({
      export_remind: [
        {workspace: home, until: 1798000000000},
        {workspace: acct(78), off: true},
      ],
    }),
    null
  );
  assert.equal(
    ok({export_remind: [{workspace: home, until: 1798000000000, off: true}]}),
    'bad_field',
    'one or the other'
  );
  assert.equal(
    ok({
      export_remind: [
        {workspace: home, off: true},
        {workspace: home, until: 1},
      ],
    }),
    'bad_field',
    'each workspace once'
  );
  assert.equal(
    ok({export_remind: [{workspace: home, off: false}]}),
    'bad_field'
  );
  assert.equal(
    ok({my_auto_export: [{workspace: home, every: 'month', to: 'folder'}]}),
    null
  );
  assert.equal(
    ok({my_auto_export: [{workspace: home, every: 'day', to: 'folder'}]}),
    'bad_field'
  );
  assert.equal(
    ok({remind_off: ['export']}),
    null,
    "the export reminder's switch"
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {remind_off: ['export']},
      personal,
      ctx(),
      24,
      WS
    ),
    'bad_field',
    "an older app's"
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {export_remind: []},
      whole({name: 'Home', currency: 'INR'}),
      ctx(),
      25,
      WS
    ),
    'bad_field',
    "not a household's"
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {auto_export: {every: 'week', to: 'bucket'}},
      whole({name: 'Home', currency: 'INR'}),
      ctx(),
      25,
      WS
    ),
    null,
    "the workspace's own"
  );
  assert.equal(
    v3(
      'workspace',
      'update',
      {auto_export: {every: 'week'}},
      whole({name: 'Home', currency: 'INR'}),
      ctx(),
      25,
      WS
    ),
    'bad_field'
  );
});

// --- version 26 (step 6, part 4): saved queries ---

/**
 * Make the context for the writer of a saved query.
 *
 * The writer can use the console or not, and is an earner or not.
 *
 * @param who - The user who writes the query.
 * @param console - True if the role of the writer lets it use the console.
 * @param earner - True if the writer is an earner.
 * @returns The context.
 */
function queryWriter(who: Uint8Array, console = true, earner = false): Context {
  return {
    ...ctx(),
    author: who,
    isEarner: () => earner,
    may: (user, t) => console && t === 'console',
  };
}

test("version 26: a saved query is a view of the console's page, saved and changed only with the console", () => {
  const q: Fields = {
    name: 'Big spends',
    path: '/analytics/sql',
    query: 'select * from entries where amount > 1000000',
    who: 'all',
    made_by: ME,
  };
  assert.equal(v3('view', 'create', q, none, queryWriter(ME)), null);
  assert.equal(
    v3(
      'view',
      'create',
      {...q, query: 'x'.repeat(8000)},
      none,
      queryWriter(ME)
    ),
    null,
    '8,000 characters'
  );
  assert.equal(
    v3(
      'view',
      'create',
      {...q, query: 'x'.repeat(8001)},
      none,
      queryWriter(ME)
    ),
    'bad_field'
  );
  assert.equal(
    v3(
      'view',
      'create',
      {...q, path: '/analytics/pivot', query: 'x'.repeat(2001)},
      none,
      queryWriter(ME)
    ),
    'bad_field',
    'other views keep 2,000'
  );
  assert.equal(
    v3('view', 'create', q, none, queryWriter(ME, false)),
    'not_allowed',
    'without the console'
  );
  assert.equal(
    v3('view', 'create', q, none, queryWriter(ME), 25),
    'bad_field',
    'version 25 knows no console'
  );
  const shared = whole(q);
  assert.equal(
    v3(
      'view',
      'update',
      {query: 'select 1'},
      shared,
      queryWriter(PARTNER, true, true)
    ),
    null,
    'any earner, a shared one'
  );
  assert.equal(
    v3('view', 'update', {name: 'Big'}, shared, queryWriter(ME, false)),
    'not_allowed',
    'its maker, the console taken away'
  );
  assert.equal(
    v3('view', 'delete', {}, shared, queryWriter(ME, false)),
    null,
    'but they can delete it'
  );
  assert.equal(
    v3(
      'view',
      'update',
      {path: '/analytics/sql', query: 'select 1'},
      whole({...q, path: '/analytics/wide', query: ''}),
      queryWriter(ME, false)
    ),
    'not_allowed',
    'nor turn a view into one'
  );
});

test("version 26: a saved query's variables, and SQL snippets", () => {
  const q: Fields = {
    name: 'Spends since',
    path: '/analytics/sql',
    query: 'select * from entries where date >= {{from}}',
    who: 'me',
    made_by: ME,
    vars: [{name: 'from', type: 'date', default: '2026-01-01'}],
  };
  assert.equal(v3('view', 'create', q, none, writtenBy(ME)), null);
  assert.equal(
    v3(
      'view',
      'create',
      {...q, vars: [{name: 'From', type: 'date'}]},
      none,
      writtenBy(ME)
    ),
    'bad_field',
    'lower-case names'
  );
  assert.equal(
    v3(
      'view',
      'create',
      {...q, vars: [{name: 'x', type: 'list'}]},
      none,
      writtenBy(ME)
    ),
    'bad_field'
  );
  assert.equal(
    v3(
      'view',
      'create',
      {
        ...q,
        vars: [
          {name: 'x', type: 'text'},
          {name: 'x', type: 'number'},
        ],
      },
      none,
      writtenBy(ME)
    ),
    'bad_field',
    'each once'
  );
  assert.equal(
    v3(
      'view',
      'create',
      {...q, path: '/analytics/wide', query: ''},
      none,
      writtenBy(ME)
    ),
    'bad_field',
    'only a query has variables'
  );
  const s: Fields = {name: 'Spends only', sql: "kind = 'spend'", made_by: ME};
  assert.equal(v3('snippet', 'create', s, none, writtenBy(ME)), null);
  assert.equal(
    v3('snippet', 'create', s, none, writtenBy(PARTNER)),
    'bad_field',
    'made by whoever writes it'
  );
  assert.equal(
    v3('snippet', 'create', {...s, sql: ''}, none, writtenBy(ME)),
    'bad_field'
  );
  assert.equal(
    v3(
      'snippet',
      'update',
      {sql: "kind = 'refund'"},
      whole(s),
      writtenBy(PARTNER)
    ),
    null,
    'anyone with the console changes one'
  );
  assert.equal(
    v3('snippet', 'create', s, none, writtenBy(ME), 25),
    'unknown_entity_type'
  );
});

test("a plan's values come from the content rules' PLAN, each with an empty value (review C.2.4)", () => {
  assert.deepEqual(PLAN_KEYS, [
    'amount',
    'every',
    'target',
    'by',
    'shares',
    'amount_main',
    'paused',
  ]);
  assert.deepEqual(Object.keys(PLAN_EMPTY), PLAN_KEYS);
  assert.ok(
    Object.keys(PLAN_NONE)
      .filter(k => k !== 'refill')
      .every(k => PLAN_KEYS.includes(k))
  );
});
