// The tests of the check of the app's updates (src/appcheck.ts): the hash of a
// script, and the list of releases.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {checkScript, lookup} from '../src/appcheck.ts';
import {sha256hex} from '../src/integrity.ts';

const SW = new TextEncoder().encode(
  "self.addEventListener('fetch', () => {});"
);
// The SHA-256 of SW. We calculated it apart from the code under test (that
// code also runs on a phone).
const HASH = 'aa7e969b87269f72fdfeab19e48c4fbe9d3f39c392e10f7c68a38a7a0166d71f';
const LIST = 'https://releases.example.test/releases.json';
/**
 * Make a list of releases.
 *
 * @param rows - The releases.
 * @returns The list, as the release workflow writes it.
 */
const listing = (...rows: object[]) => ({releases: rows});

/**
 * Make a replacement for fetch.
 *
 * It gives the script of the service worker from the server. It gets the list
 * from `list`.
 *
 * @param list - The function that gives the response for the list.
 * @returns The replacement (`f`), and the URL and options of each request that
 *   it got (`asked`).
 */
function server(list: (init?: RequestInit) => Response | Promise<Response>) {
  const asked: Array<[string, RequestInit | undefined]> = [];
  /**
   * Answer a request with the list if the URL is the list's URL, or with the
   * script if not.
   *
   * @param input - The URL or the request.
   * @param init - The options of the request.
   * @returns The response.
   */
  const f: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push([url, init]);
    return url === LIST ? list(init) : new Response(SW);
  };
  return {f, asked};
}

test('sha256hex is SHA-256 as hex', async () => {
  assert.equal(await sha256hex(SW), HASH);
});

test("the list: a release by its worker's hash; anything else isn't one; a list that isn't one can't be read", () => {
  assert.deepEqual(
    lookup(listing({version: 'v1.4.0', sw_sha256: HASH}), HASH),
    {state: 'release', version: 'v1.4.0'}
  );
  assert.deepEqual(
    lookup(listing({version: 'v1.4.0', sw_sha256: '0'.repeat(64)}), HASH),
    {state: 'not-release'}
  );
  assert.deepEqual(
    lookup(listing({sw_sha256: HASH}), HASH),
    {state: 'not-release'},
    'an entry without a version'
  );
  for (const junk of [null, {}, {releases: 'x'}, []])
    assert.deepEqual(lookup(junk, HASH), {state: 'unchecked'});
});

test("a waiting worker's script is hashed and looked up; the list is asked for without cookies or a referrer", async () => {
  const {f, asked} = server(() =>
    Response.json(listing({version: 'v1.4.0', sw_sha256: HASH}))
  );
  assert.deepEqual(
    await checkScript('/sw.js', {on: true, list: LIST, fetch: f}),
    {check: {state: 'release', version: 'v1.4.0'}, hash: HASH}
  );
  assert.deepEqual(
    asked.map(([u]) => u),
    ['/sw.js', LIST]
  );
  assert.equal(asked[1][1]?.credentials, 'omit');
  assert.equal(asked[1][1]?.referrerPolicy, 'no-referrer');
  assert.equal(
    asked[0][1]?.cache,
    'no-store',
    "the server's script now, not a kept copy"
  );
});

test("not a release, couldn't check, and off", async () => {
  const other = server(() =>
    Response.json(listing({version: 'v1.3.0', sw_sha256: 'f'.repeat(64)}))
  );
  assert.deepEqual(
    (await checkScript('/sw.js', {on: true, list: LIST, fetch: other.f})).check,
    {state: 'not-release'}
  );
  for (const list of [
    () => new Response('', {status: 404}),
    () => Promise.reject(new TypeError('offline')),
    () => new Response('not json'),
  ]) {
    assert.deepEqual(
      (
        await checkScript('/sw.js', {
          on: true,
          list: LIST,
          fetch: server(list).f,
        })
      ).check,
      {state: 'unchecked'}
    );
  }
  const off = server(() => Response.json(listing()));
  assert.deepEqual(
    await checkScript('/sw.js', {on: false, list: LIST, fetch: off.f}),
    {check: {state: 'off'}}
  );
  assert.deepEqual(
    await checkScript('/sw.js', {on: true, list: '', fetch: off.f}),
    {check: {state: 'off'}},
    'a build with no list'
  );
  assert.equal(off.asked.length, 0, 'off asks nobody');
});
