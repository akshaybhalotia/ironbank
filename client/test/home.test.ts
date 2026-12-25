// The tests of Home and its members: parts, shares and the money that each
// member handed over (build.md, Home's ratio, Home's income check).
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  handing,
  partsFor,
  shareMonths,
  split,
  type ShareHead,
} from '../src/home.ts';
import {headMonths, incomeMonths} from '../src/months.ts';

const [YOU, PARTNER, HOUSEMATE] = ['aa', 'bb', 'cc'];
const RATIO = [
  {
    from: '2026-12-16',
    shares: [
      {member: YOU, part: 6000},
      {member: PARTNER, part: 4000},
    ],
  },
];
/**
 * Make a head in INR that gets the same amount in November and December 2026.
 *
 * @param name - The name of the head.
 * @param given - The amount that the head gets each month.
 * @param more - Other fields of the head.
 * @returns The head.
 */
const head = (
  name: string,
  given: number,
  more: Partial<ShareHead> = {}
): ShareHead => ({
  name,
  currency: 'INR',
  months: [
    {start: '2026-11-01', given},
    {start: '2026-12-01', given},
  ],
  ...more,
});

test('an amount split by parts adds up exactly, largest remainders first, the earlier on a tie', () => {
  assert.deepEqual(
    [...split(6350000, RATIO[0].shares)],
    [
      [YOU, 3810000],
      [PARTNER, 2540000],
    ]
  );
  const thirds = split(100, [
    {member: YOU, part: 3333},
    {member: PARTNER, part: 3333},
    {member: HOUSEMATE, part: 3334},
  ]);
  assert.deepEqual(
    [...thirds.values()].reduce((a, b) => a + b),
    100
  );
  assert.equal(thirds.get(HOUSEMATE), 34, 'the largest remainder');
  assert.deepEqual(
    [
      ...split(1, [
        {member: YOU, part: 5000},
        {member: PARTNER, part: 5000},
      ]),
    ],
    [
      [YOU, 1],
      [PARTNER, 0],
    ]
  );
  assert.equal(split(100, []).size, 0);
});

test("which parts apply in a month: a head's own, then Home's ratio from when it's set, or the only member's", () => {
  const later = [
    ...RATIO,
    {
      from: '2027-01-01',
      shares: [
        {member: YOU, part: 5000},
        {member: PARTNER, part: 3000},
        {member: HOUSEMATE, part: 2000},
      ],
    },
  ];
  const plain = head('Rent', 1);
  assert.deepEqual(
    partsFor(plain, RATIO, '2026-11-01', 1, null),
    RATIO[0].shares,
    'the first ratio covers the months before it'
  );
  assert.deepEqual(
    partsFor(plain, later, '2026-12-01', 1, null),
    RATIO[0].shares,
    'set during December'
  );
  assert.deepEqual(
    partsFor(plain, later, '2027-01-01', 1, null),
    later[1].shares,
    'the new one, from January'
  );
  const own = [
    {member: YOU, part: 5000},
    {member: PARTNER, part: 5000},
  ];
  const electricity = head('Electricity', 1, {
    shares: own,
    reshared: [{from: '2027-01-01', shares: later[1].shares}],
  });
  assert.deepEqual(
    partsFor(electricity, later, '2026-12-01', 1, null),
    own,
    'its own, until reshared'
  );
  assert.deepEqual(
    partsFor(electricity, later, '2027-01-01', 1, null),
    later[1].shares
  );
  assert.deepEqual(
    partsFor(plain, [], '2026-12-01', 1, YOU),
    [{member: YOU, part: 10000}],
    'one member, no ratio'
  );
  assert.deepEqual(
    partsFor(plain, [], '2026-12-01', 1, null),
    [],
    'no ratio and two members: no parts'
  );
});

test("each member's share, by month and currency, with each head's part", () => {
  const cloud = head('Cloud storage', 1000, {
    currency: 'USD',
    inMain: n => n * 85,
  });
  const months = shareMonths(
    [head('Rent', 4000000), head('Groceries', 2350000), cloud],
    RATIO,
    1,
    null
  );
  assert.deepEqual(
    months.map(m => `${m.start} ${m.currency}`),
    ['2026-11-01 INR', '2026-11-01 USD', '2026-12-01 INR', '2026-12-01 USD']
  );
  const dec = months[2].byMember.get(YOU)!;
  assert.equal(dec.amount, 3810000);
  assert.deepEqual(dec.heads, [
    {name: 'Rent', amount: 2400000},
    {name: 'Groceries', amount: 1410000},
  ]);
  assert.equal(
    months[3].byMember.get(PARTNER)!.main,
    400 * 85,
    "at the head's rate in the main currency"
  );
  assert.equal(
    shareMonths([head('Rent', 0)], RATIO, 1, null).length,
    0,
    'a month a head gets nothing adds no share'
  );
});

test("Home's check per member: this month's share, what's handed over, and what's carried from before", () => {
  const shares = shareMonths(
    [head('Rent', 4000000), head('Groceries', 2350000)],
    RATIO,
    1,
    null
  );
  const handed = [
    // ₹1,000.00 short in November.
    {date: '2026-11-02', member: YOU, n: 3710000},
    {date: '2026-11-05', member: PARTNER, n: 2540000},
    {date: '2026-12-02', member: YOU, n: 3500000},
    // ₹38,600.00 in December, which is ₹500.00 more than the share of December.
    {date: '2026-12-07', member: YOU, n: 360000},
    // After this month, thus not counted yet.
    {date: '2027-01-02', member: PARTNER, n: 100},
  ];
  const h = handing(shares, handed, [YOU, PARTNER], 1, '2026-12-18');
  assert.equal(h.name, '2026-12');
  assert.deepEqual(h.byMember, [
    {
      member: YOU,
      share: 3810000,
      handed: 3860000,
      carried: 100000,
      toGo: 50000,
    },
    {member: PARTNER, share: 2540000, handed: 0, carried: 0, toGo: 2540000},
  ]);
  const ahead = handing(
    shares,
    [{date: '2026-11-02', member: YOU, n: 3810000 + 3860000}],
    [YOU, PARTNER],
    1,
    '2026-12-18'
  );
  assert.equal(
    ahead.byMember[0].toGo,
    -50000,
    'ahead: below zero, counted toward the months after'
  );
});

test("someone who's left keeps their share until a new ratio applies, listed after the members", () => {
  const ratio = [
    {
      from: '2026-12-01',
      shares: [
        {member: YOU, part: 5000},
        {member: PARTNER, part: 3000},
        {member: HOUSEMATE, part: 2000},
      ],
    },
  ];
  const h = handing(
    shareMonths([head('Rent', 6350000)], ratio, 1, null),
    [],
    [YOU, PARTNER],
    1,
    '2026-12-18'
  );
  assert.deepEqual(
    h.byMember.map(x => [x.member, x.share]),
    [
      [YOU, 3175000],
      [PARTNER, 1905000],
      [HOUSEMATE, 1270000],
    ]
  );
});

test("your Home head: each month's share goes in, and what you hand over comes out", () => {
  const flows = [
    {date: '2026-11-01', type: 'share', n: 3810000},
    {date: '2026-11-02', type: 'moved', n: -3710000},
    {date: '2026-12-01', type: 'share', n: 3810000},
    {date: '2026-12-02', type: 'moved', n: -3500000},
    {date: '2026-12-07', type: 'moved', n: -34000},
    {date: '2026-12-10', type: 'moved', n: 500000}, // Money back from Home.
  ];
  const months = headMonths(
    {kind: 'home', from: '2026-11-01'},
    flows,
    1,
    '2026-12-18'
  );
  assert.deepEqual(
    months.map(m => [m.name, m.given, m.handed, m.left]),
    [
      ['2026-11', 3810000, 3710000, 100000],
      ['2026-12', 3810000, 3034000, 876000],
    ]
  );
});

test("your income check counts a Home head in another currency at its share's amount in your main currency (19b)", () => {
  const homeHead = {
    name: 'Home',
    currency: 'USD',
    minor: 2,
    kind: 'home',
    from: '2026-12-01',
  };
  const months = headMonths(
    homeHead,
    [{date: '2026-12-01', type: 'share', n: 40000, main: 3400000}],
    1,
    '2026-12-18'
  );
  assert.equal(months[0].givenMain, 3400000);
  const check = incomeMonths(
    [{from: '2026-12-01', amount: 10000000}],
    'INR',
    [{...homeHead, months}],
    [],
    [],
    1,
    '2026-12-18'
  );
  assert.equal(check[0].given, 3400000);
});
