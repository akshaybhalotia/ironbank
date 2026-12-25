// The tests of currencies and amounts (src/money.ts): decimals, names, symbols,
// formats, typed amounts and totals.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  currencies,
  currencyName,
  currencySymbol,
  formatAmount,
  joinAmount,
  minorUnits,
  parseAmount,
  regionCurrency,
  totals,
} from '../src/money.ts';

test('decimal places come from the currency', () => {
  assert.deepEqual(['INR', 'USD', 'JPY', 'KWD'].map(minorUnits), [2, 2, 0, 3]);
});

test('names and symbols', () => {
  assert.equal(currencyName('INR'), 'Indian rupee');
  assert.equal(currencyName('USD', true), 'US dollars');
  assert.deepEqual(['INR', 'USD', 'AUD'].map(currencySymbol), ['₹', '$', 'A$']);
});

test('amounts: rupees in Indian grouping, a true minus sign', () => {
  assert.equal(formatAmount(12000000, 'INR', 2), '₹1,20,000.00');
  assert.equal(formatAmount(-30000, 'INR', 2), '−₹300.00');
  assert.equal(formatAmount(20000000, 'USD', 2), '$200,000.00');
  assert.equal(formatAmount(1500, 'JPY', 0), '¥1,500');
});

test('typed amounts become whole units, without floats', () => {
  assert.equal(parseAmount('1,20,000.00', 2), 12000000);
  assert.equal(parseAmount('₹ 300', 2), 30000);
  assert.equal(parseAmount('0.1', 2), 10);
  assert.equal(parseAmount('−5.5', 2), -550);
  assert.equal(
    parseAmount('12.345', 2),
    null,
    'more decimals than the currency has'
  );
  assert.equal(parseAmount('1500', 0), 1500);
  for (const bad of ['', '.', 'abc', '1.2.3', '9'.repeat(17)])
    assert.equal(parseAmount(bad, 2), null, bad);
});

test("the browser region's currency, when there's one clear match", () => {
  assert.equal(regionCurrency('en-IN'), 'INR');
  assert.equal(regionCurrency('hi'), 'INR');
  assert.equal(regionCurrency('en-US'), 'USD');
  assert.equal(regionCurrency('de-DE'), 'EUR');
  assert.equal(regionCurrency('ja'), 'JPY');
  assert.equal(regionCurrency('es-CU'), null, 'two currencies');
  assert.equal(regionCurrency('not a locale'), null);
});

test('totals by currency, held and owed apart, closed accounts left out', () => {
  const t = totals([
    {currency: 'INR', minor: 2, side: 'held', balance: 12000000, closed: false},
    {currency: 'INR', minor: 2, side: 'held', balance: 416000, closed: false},
    {currency: 'INR', minor: 2, side: 'owed', balance: -1240000, closed: false},
    {currency: 'INR', minor: 2, side: 'held', balance: 500, closed: true},
    {currency: 'USD', minor: 2, side: 'held', balance: 20000, closed: false},
  ]);
  assert.deepEqual(t.get('INR'), {held: 12416000, owed: 1240000, minor: 2});
  assert.deepEqual(t.get('USD'), {held: 20000, owed: 0, minor: 2});
});

test('historic currencies are left out', () => {
  const list = currencies();
  assert.ok(
    list.includes('INR') &&
      list.includes('SLE') &&
      !list.includes('SLL') &&
      !list.includes('ZWL')
  );
  assert.equal(regionCurrency('en-SL'), 'SLE');
});

/**
 * Make the parts of a formatted amount, as Intl gives them.
 *
 * @param x - The type and the text of each part.
 * @returns The parts.
 */
function parts(
  ...x: Array<[Intl.NumberFormatPartTypes, string]>
): Intl.NumberFormatPart[] {
  return x.map(([type, value]) => ({type, value}));
}

test("amounts are written the same in every browser: Safari's space after a symbol goes, a letter code keeps its own", () => {
  assert.equal(
    joinAmount(
      parts(
        ['minusSign', '-'],
        ['currency', '₹'],
        ['literal', '\u00a0'],
        ['integer', '1'],
        ['group', ','],
        ['integer', '500'],
        ['decimal', '.'],
        ['fraction', '00']
      )
    ),
    '−₹1,500.00'
  );
  assert.equal(
    joinAmount(
      parts(['currency', '$'], ['literal', '\u202f'], ['integer', '5'])
    ),
    '$5'
  );
  assert.equal(
    joinAmount(
      parts(['currency', 'CHF'], ['literal', '\u00a0'], ['integer', '5'])
    ),
    'CHF\u00a05'
  );
});
