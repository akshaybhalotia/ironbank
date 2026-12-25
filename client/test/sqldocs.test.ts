// The tests of the words that tell about the tables of the SQL console
// (src/sqldocs.ts), and of the schema of the console.
import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {columnAbout, EXAMPLES, samples} from '../src/sqldocs.ts';
import {SCHEMA, SCHEMA_VERSION, tableOf} from '../src/exports.ts';

test("the console's tables in words: a column's description, its table's first; up to three different values, shortened", () => {
  assert.equal(
    columnAbout('heads', 'kind'),
    'monthly, yearly, years or target'
  );
  assert.match(
    columnAbout('entries', 'amount'),
    /^Whole minor units: 123450 in INR \(minor 2\) is ₹1,234\.50/
  );
  assert.equal(columnAbout('entries', 'nothing'), '');
  const t = {
    name: 'accounts',
    columns: ['name', 'id'],
    rows: [
      ['Cash', 'ab'.repeat(16)],
      ['Cash', null],
      ['', 'cd'],
      ['Salary', 'ef'],
      ['Card', 'gh'],
      ['Loan', 'ij'],
    ],
  };
  assert.deepEqual(samples(t, 'name'), ['Cash', 'Salary', 'Card']);
  assert.deepEqual(samples(t, 'id'), ['abababababab…', 'cd', 'ef']);
  assert.equal(EXAMPLES.length, 3);
});

test('console schema 1 is pinned: saved queries run on it, so a rename or a new type is schema 2 (review C.3.1)', () => {
  const pinned = SCHEMA.map(
    t =>
      `${t.name}(${t.columns.map(c => `${c.name}${c.type === 'integer' ? ':int' : ''}${c.currency ? `@${c.currency}` : ''}`).join(',')})`
  ).join(' ');
  assert.equal(SCHEMA_VERSION, 1);
  assert.equal(
    pinned,
    [
      'entries(kind,date,account,amount:int@currency,currency,minor:int,other_account,other_amount:int@other_currency,other_currency,head,head_amount:int@head_currency,head_currency,main_amount:int@main_currency,main_currency,income_kind,note,tags,recorded_by,id)',
      'accounts(name,type,currency,minor:int,opening:int@currency,opened,closed:int,balance:int@currency,whose,id)',
      'heads(group,name,kind,currency,minor:int,stopped:int,id)',
      'months(month,group,head,currency,minor:int,got:int@currency,spent:int@currency,left:int@currency,head_id)',
      'groups(name,id)',
      'entry_tags(entry_id,tag)',
      'members(name,role,id)',
      'currencies(currency,minor:int)',
      'changes(at,who,kind,action,record_id)',
    ].join(' ')
  );
  for (const t of SCHEMA)
    for (const c of t.columns)
      assert.ok(c.about, `${t.name}.${c.name} has words`);
  assert.throws(
    () => tableOf('groups', [{name: 'Home', colour: 'red'}]),
    /groups has no column colour/
  );
});
