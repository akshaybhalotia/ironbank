// The tests of the exports (src/exports.ts): decimals, CSV, file names, zip
// files and the SQL tables.
import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {
  asDecimals,
  createSql,
  crc32,
  csv,
  decimal,
  fileName,
  slug,
  zip,
} from '../src/exports.ts';

/**
 * Give the number of decimals of a currency in these tests.
 *
 * Yen has no decimals.
 *
 * @param c - The code of the currency.
 * @returns The number of decimals (0 for JPY, 2 for all other currencies).
 */
function yenMinor(c: string): number {
  return c === 'JPY' ? 0 : 2;
}

test('amounts as decimals, from the smallest unit', () => {
  assert.equal(decimal(123450, 2), '1234.50');
  assert.equal(decimal(-5, 2), '-0.05');
  assert.equal(decimal(0, 2), '0.00');
  assert.equal(decimal(1500, 0), '1500');
  assert.equal(decimal(1234567, 3), '1234.567');
});

test('CSV: quoted where it must be, a formula kept from running, numbers as they are', () => {
  const t = csv({
    columns: ['note', 'amount'],
    rows: [
      ['Tea, biscuits', '-12.50'],
      ['A "big" one', null],
      ['=1+2', '3.00'],
      ['-ve balance', '-1'],
      ['Line\nbreak', 4],
    ],
  });
  assert.equal(
    t,
    '\ufeffnote,amount\r\n"Tea, biscuits",-12.50\r\n"A ""big"" one",\r\n\'=1+2,3.00\r\n\'-ve balance,-1\r\n"Line\nbreak",4\r\n'
  );
});

test("file names from a workspace's name", () => {
  assert.equal(slug('Home'), 'Home');
  assert.equal(slug('  Food by tag / 2026 '), 'Food-by-tag-2026');
  assert.equal(slug('घर'), 'घर');
  assert.equal(slug('///'), 'export');
  assert.equal(
    fileName('Home', '2026-12-23', 'zip'),
    'tallybound-Home-2026-12-23.zip'
  );
});

test("a stored zip: CRC-32, headers, each file's bytes and the directory", () => {
  const enc = new TextEncoder();
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  const files = [
    {name: 'entries.csv', data: enc.encode('a,b\r\n')},
    {name: 'accounts.csv', data: enc.encode('')},
  ];
  const z = zip(files, '2026-12-23');
  const v = new DataView(z.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50, 'a local header first');
  assert.equal(v.getUint32(14, true), crc32(files[0].data));
  assert.equal(new TextDecoder().decode(z.slice(30, 41)), 'entries.csv');
  assert.equal(new TextDecoder().decode(z.slice(41, 46)), 'a,b\r\n');
  const end = z.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054b50, "the directory's end last");
  assert.equal(v.getUint16(end + 10, true), 2, 'two files');
  const dirAt = v.getUint32(end + 16, true);
  assert.equal(v.getUint32(dirAt, true), 0x02014b50);
  assert.equal(v.getUint16(dirAt + 12, true) >> 0, 0, 'no time');
  assert.equal(
    v.getUint16(dirAt + 14, true),
    ((2026 - 1980) << 9) | (12 << 5) | 23,
    'the day'
  );
});

test("the tables in minor units (part 4, 1a); CSV's decimals by each amount's own currency, without minor", () => {
  const t = {
    name: 'entries',
    columns: [
      'amount',
      'currency',
      'minor',
      'head_amount',
      'head_currency',
      'main_amount',
      'main_currency',
      'note',
    ],
    rows: [
      [125050, 'INR', 2, 1500, 'USD', null, null, 'x'],
      [500, 'JPY', 0, null, null, 41500, 'INR', 'y'],
    ],
  };
  assert.equal(
    createSql(t),
    'create table "entries" ("amount" integer, "currency" text, "minor" integer, "head_amount" integer, "head_currency" text, "main_amount" integer, "main_currency" text, "note" text)'
  );
  assert.deepEqual(asDecimals(t, yenMinor), {
    name: 'entries',
    columns: [
      'amount',
      'currency',
      'head_amount',
      'head_currency',
      'main_amount',
      'main_currency',
      'note',
    ],
    rows: [
      ['1250.50', 'INR', '15.00', 'USD', null, null, 'x'],
      ['500', 'JPY', null, null, '415.00', 'INR', 'y'],
    ],
  });
});
