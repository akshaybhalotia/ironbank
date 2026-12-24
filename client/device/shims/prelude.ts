// What the client's Node tests take from Node, for a phone's page: process.env (the server is this page's own),
// a Buffer good enough for hex, and the cookie relay (device/build.ts swaps it into test/helpers.ts's jarFetch).
const g = globalThis as any;
g.process ??= {
  env: {IRONBANK_TEST_SERVER: location.origin},
  pid: Math.floor(Math.random() * 1e6),
  platform: 'ios',
  versions: {},
};
g.Buffer ??= {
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
};
const b64 = (u: Uint8Array) => {
  let s = '';
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s);
};
g.__relayFetch = async (
  url: string,
  init: RequestInit = {}
): Promise<Response & {setCookies: string[]}> => {
  const u = new URL(url, location.origin);
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const body =
    init.body == null
      ? null
      : b64(
          typeof init.body === 'string'
            ? new TextEncoder().encode(init.body)
            : new Uint8Array(init.body as ArrayBuffer)
        );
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
  const x = JSON.parse(decodeURIComponent(meta));
  const res = new Response(
    [101, 204, 205, 304].includes(x.status) ? null : r.body,
    {status: x.status, headers: x.headers}
  ) as Response & {setCookies: string[]};
  res.setCookies = x.setCookie;
  return res;
};
