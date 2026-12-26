// This shim gives the parts of Node that the Node tests of the client use, for
// the page on a phone:
// - `process.env`. The server is the server of this page.
// - A `Buffer` that is sufficient for hex.
// - The cookie relay. device/build.ts puts it into `jarFetch` in
//   test/helpers.ts.
import * as readers from '../../src/check.ts';

if (Reflect.get(globalThis, 'process') == null)
  Object.assign(globalThis, {
    process: {
      env: {TALLYBOUND_TEST_SERVER: location.origin},
      pid: Math.floor(Math.random() * 1e6),
      platform: 'ios',
      versions: {},
    },
  });
if (Reflect.get(globalThis, 'Buffer') == null)
  Object.assign(globalThis, {
    Buffer: {
      from: (b: ArrayLike<number> | string, enc?: string) => {
        const u =
          typeof b === 'string'
            ? enc === 'hex'
              ? Uint8Array.from(b.match(/../g) ?? [], h => parseInt(h, 16))
              : new TextEncoder().encode(b)
            : Uint8Array.from(b);
        return Object.assign(u, {
          toString: (e?: string) =>
            e === 'hex'
              ? [...u].map(x => x.toString(16).padStart(2, '0')).join('')
              : new TextDecoder().decode(u),
        });
      },
    },
  });
/**
 * Encode bytes as base64.
 *
 * @param u - The bytes.
 * @returns The base64 text.
 */
const b64 = (u: Uint8Array) => {
  let s = '';
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s);
};

/**
 * Get the bytes of the body of a request, for the relay.
 *
 * @param body - The body: a string or bytes.
 * @returns The bytes.
 * @throws TypeError if the body is not a string or bytes.
 */
function bodyBytes(body: BodyInit): Uint8Array {
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body))
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError('the relay sends only strings and bytes');
}

/**
 * Send a request through the relay of the proxy, with the cookies of the test.
 *
 * @param url - The URL, on the server of this page.
 * @param init - The options of the request.
 * @returns The response, with the cookies that it sets.
 * @throws TypeError if the relay fails.
 * @throws Malformed if a value from the relay has an incorrect type.
 */
async function relayFetch(
  url: string,
  init: RequestInit = {}
): Promise<Response & {setCookies: string[]}> {
  const u = new URL(url, location.origin);
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const body = init.body == null ? null : b64(bodyBytes(init.body));
  const r = await fetch('/__relay', {
    method: 'POST',
    signal: init.signal,
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({
      method: init.method ?? 'GET',
      path: u.pathname + u.search,
      headers,
      body,
    }),
  });
  const meta = r.headers.get('x-relay');
  if (!r.ok || !meta) throw new TypeError('relay failed');
  const x = readers.rec(JSON.parse(decodeURIComponent(meta)), 'x-relay');
  const status = readers.num(x.status, 'status');
  const res = new Response(
    [101, 204, 205, 304].includes(status) ? null : r.body,
    {
      status,
      headers: Object.fromEntries(
        Object.entries(readers.rec(x.headers, 'headers')).map(([k, v]) => [
          k,
          readers.str(v, k),
        ])
      ),
    }
  );
  return Object.assign(res, {
    setCookies: readers.listOf(x.setCookie, readers.str, 'setCookie'),
  });
}
Object.assign(globalThis, {relayFetch});
