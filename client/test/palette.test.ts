// The tests of the command palette (src/palette.ts): matches, marks and
// recent choices.
import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {
  before,
  find,
  marks,
  remember,
  score,
  type Item,
} from '../src/palette.ts';

const items: Item[] = [
  {id: 'add:spend', section: 'action', label: 'Add spend', key: 'N'},
  {id: 'add-to:g1', section: 'action', label: 'Add spend to Groceries'},
  {
    id: 'head:g1',
    section: 'place',
    label: 'Groceries',
    words: 'budget head',
    meta: 'Budget head, Food',
  },
  {id: 'head:r1', section: 'place', label: 'Rent', words: 'budget head'},
  {
    id: 'account:s1',
    section: 'place',
    label: 'Joint savings',
    words: 'account',
  },
  {
    id: 'view:t',
    section: 'view',
    label: 'Trends: Groceries',
    words: 'analytics',
  },
];

test("the palette: every word must match the name or the kind's words, best first, in sections", () => {
  assert.equal(score('groc', items[2]), 1);
  assert.equal(
    score('head groc', items[2]),
    3,
    "a kind's word counts one worse"
  );
  assert.equal(score('groceries', items[2]), -1, 'the exact name first');
  assert.equal(score('groc rent', items[2]), null);
  assert.equal(score('  ', items[2]), null);
  const parts = find(items, 'groc');
  assert.deepEqual(
    parts.map(p => [p.section, p.found.map(f => f.item.id)]),
    [
      ['action', ['add-to:g1']],
      ['place', ['head:g1']],
      ['view', ['view:t']],
    ]
  );
  assert.deepEqual(
    find(items, 'budget head').map(p => p.found.map(f => f.item.id)),
    [['head:r1', 'head:g1']],
    'shorter names first on a tie'
  );
});

test('the palette underlines word starts first, joined where they touch, and cuts each section to its limit', () => {
  assert.deepEqual(marks('groc', 'Add spend to Groceries'), [[13, 17]]);
  assert.deepEqual(marks('sp add', 'Add spend'), [
    [0, 3],
    [4, 6],
  ]);
  assert.deepEqual(marks('ad add', 'Add'), [[0, 3]]);
  assert.deepEqual(marks('end', 'Add spend'), [[6, 9]]);
  const many: Item[] = Array.from({length: 12}, (slot, i) => ({
    id: `h${i}`,
    section: 'place',
    label: `Head ${i}`,
  }));
  const [p] = find(many, 'head');
  assert.equal(p.found.length, 8);
  assert.equal(p.more, 4);
  assert.equal(
    find(many, 'head', ['place'])[0].found.length,
    12,
    'and 4 more shows them all'
  );
});

test('before typing: recent choices still there, then the common ones; a choice goes to the front', () => {
  assert.deepEqual(
    before(items, ['head:r1', 'gone', 'head:g1'], ['add:spend', 'head:g1']).map(
      x => x.id
    ),
    ['head:r1', 'head:g1', 'add:spend']
  );
  assert.deepEqual(remember(['a', 'b', 'c'], 'b'), ['b', 'a', 'c']);
});
