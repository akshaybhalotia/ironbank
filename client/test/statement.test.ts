// The tests of how the import reads the statement of a bank or the template
// of Tallybound (version 12).
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  TEMPLATE_COLUMNS,
  currencyIn,
  dateFormats,
  decimalMarks,
  duplicates,
  findPairs,
  findTable,
  guessColumns,
  isTemplate,
  parseCsv,
  parseDate,
  readAmount,
  readRows,
  template,
} from '../src/statement.ts';

const BANK = `\uFEFFStatement of account,,,,,
Account: Joint savings,,,,,
Txn Date,Narration,Ref No.,Withdrawal Amt.,Deposit Amt.,Closing Balance
03/12/2026,"Monthly stock-up, Big Basket",1001,"3,250.00",,"1,20,000.00"
05/12/2026,Electricity,1002,1250,,"1,18,750.00"
10/12/2026,"Interest ""credit""",1003,,412.00,"1,19,162.00"
,,,,,
Total,,,4500.00,412.00,
`;

/**
 * Compare one row with the recorded entries and the earlier rows of the file.
 *
 * This uses the check of `duplicates()`, as the import screen uses it.
 *
 * @param r - The row.
 * @param known - The recorded entries.
 * @param earlier - The earlier rows of the file.
 * @returns The recorded entry or the earlier row, or null if there is none.
 */
const likelyDuplicate = (
  r: Parameters<ReturnType<typeof duplicates>['check']>[0],
  known: Parameters<typeof duplicates>[0],
  earlier: Array<typeof r>
) => {
  const find = duplicates(known);
  for (const e of earlier) find.add(e);
  return find.check(r);
};

test("a bank's CSV: lines above and below the table left out, quotes and BOM handled", () => {
  const cells = parseCsv(BANK);
  assert.deepEqual(cells[3], [
    '03/12/2026',
    'Monthly stock-up, Big Basket',
    '1001',
    '3,250.00',
    '',
    '1,20,000.00',
  ]);
  assert.equal(cells[5][1], 'Interest "credit"');
  const t = findTable(cells)!;
  assert.equal(t.header[0], 'Txn Date');
  assert.deepEqual(
    t.rows.map(r => r.line),
    [4, 5, 6, 8],
    'the totals line is read, and skipped later'
  );
  assert.deepEqual(
    parseCsv('a;b;c\r\n1;2;3\r\n'),
    [
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ],
    'semicolons'
  );
  assert.deepEqual(
    parseCsv('a\tb\n1\t2'),
    [
      ['a', 'b'],
      ['1', '2'],
    ],
    'tabs, no last line break'
  );
  assert.deepEqual(
    parseCsv('a,b\n"one\ntwo",2\n'),
    [
      ['a', 'b'],
      ['one\ntwo', '2'],
    ],
    'a line break inside quotes'
  );
});

test('which column is which: a first guess from the headings', () => {
  const t = findTable(parseCsv(BANK))!;
  assert.deepEqual(guessColumns(t.header), {
    amounts: 'two',
    names: {
      date: 'Txn Date',
      note: 'Narration',
      out: 'Withdrawal Amt.',
      in: 'Deposit Amt.',
    },
    date_format: 'dmy',
  });
  assert.deepEqual(
    guessColumns([
      'Value Date',
      'Transaction Date',
      'Description',
      'Amount',
      'Dr / Cr',
      'Balance',
    ]),
    {
      amounts: 'drcr',
      names: {
        date: 'Transaction Date',
        note: 'Description',
        amount: 'Amount',
        drcr: 'Dr / Cr',
      },
      date_format: 'dmy',
    }
  );
  assert.deepEqual(
    guessColumns(['Date', 'Details', 'Amount', 'Balance']).names,
    {date: 'Date', note: 'Details', amount: 'Amount'}
  );
  assert.equal(guessColumns(['Date', 'Debit', 'Credit']).amounts, 'two');
  assert.ok(isTemplate(['date', 'amount', 'note', 'kind', 'head']));
  assert.ok(!isTemplate(['Date', 'Amount', 'Balance']));
  assert.deepEqual(guessColumns(['date', 'amount', 'note']), {
    amounts: 'signed',
    names: {date: 'date', amount: 'amount', note: 'note'},
    date_format: 'ymd',
  });
});

test("dates: each way of writing them; a month's name settles the order; a day over 12 settles the rest", () => {
  assert.equal(parseDate('03/12/2026', 'dmy'), '2026-12-03');
  assert.equal(parseDate('03/12/2026', 'mdy'), '2026-03-12');
  assert.equal(parseDate('2026-12-03', 'ymd'), '2026-12-03');
  assert.equal(parseDate('2026-12-03', 'dmy'), null);
  assert.equal(parseDate('03-12-26', 'dmy'), '2026-12-03', 'two-digit years');
  assert.equal(
    parseDate('03.12.2026 10:22:11', 'dmy'),
    '2026-12-03',
    'a time left out'
  );
  assert.equal(parseDate('03-Dec-2026', 'mdy'), '2026-12-03');
  assert.equal(parseDate('Dec 3, 2026', 'dmy'), '2026-12-03');
  assert.equal(parseDate('31/02/2026', 'dmy'), null);
  assert.equal(parseDate('Total', 'dmy'), null);
  assert.deepEqual(
    dateFormats(['03/12/2026', '05/12/2026']),
    {possible: ['dmy', 'mdy'], example: '03/12/2026'},
    'every row ambiguous: asked'
  );
  assert.deepEqual(dateFormats(['03/12/2026', '15/12/2026']).possible, ['dmy']);
  assert.deepEqual(dateFormats(['12/15/2026']).possible, ['mdy']);
  assert.deepEqual(dateFormats(['2026-12-03']), {
    possible: ['ymd'],
    example: '2026-12-03',
  });
});

test('amounts as banks write them, and the currency they say', () => {
  assert.equal(readAmount('3,250.00', 2), 325000);
  assert.equal(readAmount('1,20,000.5', 2), 12000050);
  assert.equal(readAmount('(1,234.50)', 2), -123450);
  assert.equal(readAmount('1,234.50 Dr', 2), -123450);
  assert.equal(readAmount('1,234.50 Cr', 2), 123450);
  assert.equal(readAmount('-1234.5', 2), -123450);
  assert.equal(readAmount('−300', 2), -30000, 'a true minus sign');
  assert.equal(readAmount('₹ 300', 2), 30000);
  assert.equal(readAmount('Rs.300', 2), 30000);
  assert.equal(readAmount('-$12.40', 2), -1240);
  assert.equal(
    readAmount('12.345', 2),
    null,
    'more places than the currency has'
  );
  assert.equal(readAmount('12.300', 2), 1230);
  assert.equal(readAmount('', 2), null);
  assert.equal(readAmount('abc', 2), null);
  assert.equal(currencyIn(['$12.40', '3.00']), 'USD');
  assert.equal(currencyIn(['Rs. 300']), 'INR');
  assert.equal(currencyIn(['300.00']), null);
});

test("rows read with an account's columns; lines that aren't entries skipped", () => {
  const t = findTable(parseCsv(BANK))!;
  const {rows, skipped} = readRows(t, guessColumns(t.header), 2);
  assert.deepEqual(rows, [
    {
      line: 4,
      date: '2026-12-03',
      amount: -325000,
      note: 'Monthly stock-up, Big Basket',
    },
    {line: 5, date: '2026-12-05', amount: -125000, note: 'Electricity'},
    {line: 6, date: '2026-12-10', amount: 41200, note: 'Interest "credit"'},
  ]);
  assert.deepEqual(skipped, [8]);
  const drcr = findTable(
    parseCsv(
      'Date,Description,Amount,Dr/Cr\n03-Dec-2026,Rent,15000,DR\n04-Dec-2026,Refund,500,CR\n'
    )
  )!;
  assert.deepEqual(
    readRows(drcr, guessColumns(drcr.header), 2).rows.map(r => r.amount),
    [-1500000, 50000]
  );
});

test('the template: a sample row of each kind, an account column for several accounts, read back as it was written', () => {
  const one = template(['Joint savings']);
  assert.equal(one.split('\r\n')[0], 'date,amount,note,kind,head');
  const many = template(['Joint savings', 'Home card']);
  assert.equal(many.split('\r\n')[0], 'date,amount,note,kind,head,account');
  const t = findTable(parseCsv(many))!;
  const {rows} = readRows(t, guessColumns(t.header), 2);
  assert.deepEqual(
    rows.map(r => [r.kind, r.amount, r.head ?? null, r.account]),
    [
      ['spend', -325000, 'Groceries', 'Joint savings'],
      ['refund', 45000, 'Home things', 'Joint savings'],
      ['income', 8500000, null, 'Joint savings'],
      ['transfer', -1240000, null, 'Joint savings'],
      ['transfer', 1240000, null, 'Home card'],
    ]
  );
});

/**
 * Make a row of a file, as the import reads it, with no note.
 *
 * @param line - The line of the row in the file.
 * @param account - The account of the row.
 * @param amount - The amount of the row, in minor units.
 * @param date - The date of the row.
 * @param kind - The kind of the row, if the file gives it.
 * @returns The row.
 */
function fileRow(
  line: number,
  account: string,
  amount: number,
  date: string,
  kind?: string
): {
  line: number;
  account: string;
  amount: number;
  date: string;
  note: string;
  kind?: string;
} {
  return {line, account, amount, date, note: '', ...(kind ? {kind} : {})};
}

/**
 * Give the number of decimals of an account in the template test.
 *
 * The Yen card has no decimals.
 *
 * @param name - The name of the account.
 * @returns The number of decimals of its currency.
 */
function yenCardMinor(name: string): number {
  return name === 'Yen card' ? 0 : 2;
}

test('likely duplicates and the two halves of a transfer', () => {
  const known = [
    {
      id: 'e1',
      type: 'spend',
      account: 'sav',
      amount: -125000,
      date: '2026-12-05',
    },
    {
      id: 'e2',
      type: 'spend',
      account: 'card',
      amount: -1240000,
      date: '2026-12-30',
      waiting: true,
    },
    {
      id: 'e3',
      type: 'spend',
      account: 'card',
      amount: -999,
      date: '2026-12-08',
    },
  ];
  assert.deepEqual(
    likelyDuplicate(fileRow(5, 'sav', -125000, '2026-12-07'), known, []),
    {id: 'e1', date: '2026-12-05', amount: -125000}
  );
  assert.equal(
    likelyDuplicate(fileRow(5, 'sav', -125000, '2026-12-09'), known, []),
    null,
    'over 3 days apart'
  );
  assert.equal(
    likelyDuplicate(fileRow(5, 'card', -125000, '2026-12-05'), known, []),
    null,
    'another account'
  );
  assert.deepEqual(
    likelyDuplicate(
      fileRow(9, 'sav', -500, '2026-12-05'),
      [],
      [fileRow(4, 'sav', -500, '2026-12-04')]
    ),
    {line: 4, date: '2026-12-04', amount: -500},
    "the file's own earlier row"
  );
  const rows = [
    fileRow(1, 'sav', -1240000, '2026-12-08'),
    fileRow(2, 'card', 1240000, '2026-12-10'),
    fileRow(3, 'sav', 1240000, '2026-12-28'),
    fileRow(4, 'sav', -500, '2026-12-08', 'spend'),
  ];
  assert.deepEqual(findPairs(rows, known), [
    {out: 0, in: 1},
    {row: 2, known: 'e2'},
  ]);
  assert.deepEqual(
    findPairs([fileRow(1, 'sav', 999, '2026-12-08')], known),
    [],
    "a changed entry isn't offered"
  );
});

test("decimal commas, read when asked, and the file's likeliest way first (review A.14)", () => {
  assert.equal(readAmount('-12,50', 2, 'comma'), -1250);
  assert.equal(readAmount('1.234,56', 2, 'comma'), 123456);
  assert.equal(readAmount('1 234,5', 2, 'comma'), 123450);
  assert.equal(readAmount('1,234.56', 2), 123456, 'dot by default');
  assert.deepEqual(decimalMarks(['-12,50', '1.234,56', '']), ['comma', 'dot']);
  assert.deepEqual(decimalMarks(['1,234.50', '12.5']), ['dot', 'comma']);
  assert.deepEqual(
    decimalMarks(['1,234', '500']),
    ['dot', 'comma'],
    'nothing says: dot'
  );
});

test("the template into accounts with different decimals: each row in its own account's (review A.13)", () => {
  const t = findTable(
    parseCsv(
      'date,amount,note,account\n2026-12-03,-1500,Sushi,Yen card\n2026-12-03,-1500.50,Lunch,Savings\n'
    )
  )!;
  const {rows} = readRows(t, TEMPLATE_COLUMNS, yenCardMinor);
  assert.deepEqual(
    rows.map(r => r.amount),
    [-1500, -150050]
  );
});

test("a line above the table with two cells isn't its header; a Total line doesn't hide the date's way (review A.21, A.22)", () => {
  const t = findTable(
    parseCsv(
      'Account Number,1234,,,\nDate,Narration,Withdrawal,Deposit,Balance\n12/03/2026,Shop,100.00,,900.00\n'
    )
  )!;
  assert.equal(t.header[0], 'Date');
  assert.deepEqual(
    dateFormats(['12/03/2026', 'Total', '13/03/2026']).possible,
    ['dmy']
  );
});

test("a file's duplicates found by account and amount, the first match as a scan finds it (review C.4.9)", () => {
  const known = [
    {id: 'e1', type: 'spend', account: 'sav', amount: -500, date: '2026-12-01'},
    {id: 'e2', type: 'spend', account: 'sav', amount: -500, date: '2026-12-04'},
  ];
  const find = duplicates(known);
  assert.deepEqual(
    find.check(fileRow(1, 'sav', -500, '2026-12-04')),
    {id: 'e1', date: '2026-12-01', amount: -500},
    'the first recorded within 3 days'
  );
  find.add(fileRow(1, 'sav', -500, '2026-12-04'));
  // The row is added, although a different check skipped it. It still came
  // first.
  find.add(fileRow(2, 'card', -700, '2026-12-20'));
  assert.deepEqual(find.check(fileRow(3, 'card', -700, '2026-12-21')), {
    line: 2,
    date: '2026-12-20',
    amount: -700,
  });
  assert.equal(
    find.check(fileRow(4, 'card', -701, '2026-12-21')),
    null,
    'another amount'
  );
});

test('an imported note is cut by code points, as the rule counts, never inside an emoji (review C.3.9)', () => {
  const long = 'a'.repeat(199) + '🙂🙂';
  const t = {
    header: ['Date', 'Amount', 'Narration'],
    rows: [{line: 2, cells: ['01/12/2026', '-10.00', long]}],
  };
  const {rows} = readRows(t, guessColumns(t.header), 2);
  assert.equal(Array.from(rows[0].note).length, 200);
  assert.equal(rows[0].note, 'a'.repeat(199) + '🙂');
});

test('a two-column file with a trailing comma on each line still finds its header (review A.21)', () => {
  const t = findTable(
    parseCsv('Date,Amount,\n01/12/2026,-340,\n02/12/2026,1200,\n')
  )!;
  assert.deepEqual(t.header, ['Date', 'Amount', '']);
  assert.equal(t.rows.length, 2);
  assert.doesNotThrow(() => isTemplate(t.header));
});
