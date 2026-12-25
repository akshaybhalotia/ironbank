// The tests of the SQL of the console (src/sql.ts): one statement, variables
// and snippets.
import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {
  oneStatement,
  prepare,
  SqlProblem,
  varsIn,
  withSnippets,
} from '../src/sql.ts';

test("one statement at a time, a trailing semicolon allowed; semicolons in strings and comments don't count", () => {
  assert.equal(oneStatement('select 1;  '), 'select 1');
  assert.equal(
    oneStatement("select ';' as x -- a; b\n"),
    "select ';' as x -- a; b"
  );
  assert.equal(oneStatement('select 1; -- done'), 'select 1 -- done');
  assert.throws(
    () => oneStatement('select 1; delete from entries'),
    SqlProblem
  );
  assert.throws(() => oneStatement('  ;  '), /Type a query/);
  assert.throws(() => oneStatement('-- nothing'), /Type a query/);
  assert.equal(
    oneStatement("select\u00a0name from x where n = 'a\u00a0b'"),
    "select name from x where n = 'a\u00a0b'",
    'a typed non-breaking space, not in a string'
  );
});

test('variables bound as values, never pasted in; [[optional parts]] kept only with every value', () => {
  const vars = [
    {name: 'from', type: 'date' as const},
    {name: 'min', type: 'number' as const, default: '1000'},
    {name: 'word', type: 'text' as const},
  ];
  const sql =
    "select * from entries where date >= {{from}} [[and amount > {{min}}]] [[and note like '%' || {{word}} || '%']]";
  assert.deepEqual(varsIn(sql), ['from', 'min', 'word']);
  assert.deepEqual(prepare(sql, new Map(), vars, {from: '2026-01-01'}), {
    sql: 'select * from entries where date >= ? and amount > ?',
    params: ['2026-01-01', 1000],
  });
  assert.deepEqual(
    prepare(sql, new Map(), vars, {
      from: '2026-01-01',
      min: '',
      word: "o'brien",
    }).params,
    ['2026-01-01', "o'brien"],
    'a value is bound, quotes and all'
  );
  assert.throws(
    () => prepare(sql, new Map(), vars, {}),
    /Give a value for from/
  );
  assert.throws(
    () => prepare(sql, new Map(), vars, {from: '1 Jan'}),
    /needs a date/
  );
  assert.throws(
    () => prepare(sql, new Map(), vars, {from: '2026-01-01', min: 'lots'}),
    /needs a number/
  );
  assert.equal(
    prepare("select '{{from}}' as x", new Map(), vars, {}).sql,
    "select '{{from}}' as x",
    'not in a string'
  );
  assert.throws(
    () => prepare('select 1 [[ and x', new Map(), [], {}),
    /without its/
  );
});

test('snippets put in by name, inside one another, before variables are bound', () => {
  const snippets = new Map([
    ['spends', "kind = 'spend'"],
    ['big spends', '{{snippet: spends}} and amount > {{min}}'],
  ]);
  assert.equal(
    withSnippets('select * from entries where {{snippet: spends}}', snippets),
    "select * from entries where kind = 'spend'"
  );
  const p = prepare(
    'select count(*) from entries where {{ snippet: big spends }}',
    snippets,
    [{name: 'min', type: 'number'}],
    {min: '5000'}
  );
  assert.deepEqual(p, {
    sql: "select count(*) from entries where kind = 'spend' and amount > ?",
    params: [5000],
  });
  assert.throws(
    () => withSnippets('{{snippet: nope}}', snippets),
    /no snippet with the name "nope"/
  );
  assert.throws(
    () =>
      withSnippets(
        '{{snippet: loop}}',
        new Map([['loop', '{{snippet: loop}}']])
      ),
    /five deep/
  );
});

test('an unclosed /* comment runs to the end, and never hangs the scan (review A.20)', () => {
  assert.deepEqual(varsIn('select {{a}} /* {{b}}'), ['a']);
  assert.equal(
    oneStatement('select 1 /* ; select 2'),
    'select 1 /* ; select 2'
  );
  assert.deepEqual(varsIn('/*'), []);
});
