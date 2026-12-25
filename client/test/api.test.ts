// The tests of the CSRF token of the server. Until a token comes, the requests
// go one at a time. Thus they cannot each set a different cookie.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {Api} from '../src/api.ts';

test("requests made together before there's a token go one at a time, and the first token is used", async () => {
  let inFlight = 0;
  let most = 0;
  const sent: string[] = [];
  const api = new Api(async (url, init) => {
    most = Math.max(most, ++inFlight);
    sent.push(
      `${init?.method} ${url.split('/').pop()} ${new Headers(init?.headers).get('X-CSRFToken') ?? '-'}`
    );
    await new Promise(r => setTimeout(r, 5));
    inFlight--;
    return new Response('{}', {
      headers: {'X-CSRFToken': `token${sent.length}`},
    });
  });
  await Promise.all([
    api.get('setup'),
    api.post('salt', {username: 'someone'}),
  ]);
  assert.equal(most, 1);
  assert.deepEqual(sent, ['GET setup -', 'POST salt token1']);
  await Promise.all([api.get('me'), api.get('devices')]);
  assert.equal(most, 2, "once there's a token, they go together");
});

/**
 * Give no response, and fail when the request is aborted.
 *
 * @param signal - The abort signal of the request.
 * @returns A promise that only rejects, with the reason of the signal.
 */
function stall(signal: AbortSignal): Promise<never> {
  return new Promise<never>((resolve, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason))
  );
}

test("a request with no answer in time counts as offline, its answer's body included, and the next one goes", async () => {
  let calls = 0;
  const api = new Api(
    async (url, init) => {
      calls++;
      if (calls === 1) return stall(init!.signal!); // No response at all.
      if (calls === 2)
        return new Response(
          new ReadableStream({
            start: c => {
              c.enqueue(new TextEncoder().encode('{'));
              init!.signal!.addEventListener('abort', () =>
                c.error(init!.signal!.reason)
              );
            },
          }),
          {headers: {'X-CSRFToken': 't'}}
        ); // Half a response.
      return new Response('{"ok":true}', {headers: {'X-CSRFToken': 't'}});
    },
    '',
    50
  );
  await assert.rejects(api.get('me'), {code: 'offline'});
  await assert.rejects(api.get('me'), {code: 'offline'});
  assert.deepEqual(await api.get('me'), {ok: true});
  await assert.rejects(
    new Api(
      async () => new Response('{"error":"nope"}', {status: 400}),
      '',
      50
    ).get('me'),
    {code: 'nope', status: 400}
  );
});
