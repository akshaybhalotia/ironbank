// Whether a version of the app is a published ironbank release. A version's service worker names the hash of every
// file the app loads and refuses any other, so its own hash stands for the whole version; it's looked up in the list
// each release adds to (README, "Checking the app's updates"). The running, already-trusted version does the check.
import {sha256hex} from './integrity.ts';

declare const RELEASE_LIST: string; // set by build.ts: where the list is; empty, never checked

export type Check =
  | {state: 'release'; version: string}
  | {state: 'not-release'}
  | {state: 'unchecked'}
  | {state: 'off'};

export const LIST = typeof RELEASE_LIST === 'string' ? RELEASE_LIST : '';

// The list: { releases: [{ version, commit, published, client_sha256, sw_sha256 }] }.
export function lookup(list: unknown, hash: string): Check {
  const rows = (list as {releases?: unknown} | null)?.releases;
  if (!Array.isArray(rows)) return {state: 'unchecked'};
  const hit = rows.find(
    r => r?.sw_sha256 === hash && typeof r.version === 'string'
  );
  return hit
    ? {state: 'release', version: hit.version}
    : {state: 'not-release'};
}

// A service worker's script, hashed and looked up. The list is fetched without cookies or a referrer.
export async function checkScript(
  scriptUrl: string,
  opts: {on: boolean; list?: string; fetch?: typeof fetch}
): Promise<{check: Check; hash?: string}> {
  const list = opts.list ?? LIST;
  const get = opts.fetch ?? fetch.bind(globalThis);
  if (!opts.on || !list) return {check: {state: 'off'}};
  let hash: string | undefined;
  try {
    const signal = AbortSignal.timeout(10_000);
    const script = await get(scriptUrl, {cache: 'no-store', signal});
    if (!script.ok) return {check: {state: 'unchecked'}};
    hash = await sha256hex(await script.arrayBuffer());
    const res = await get(list, {
      cache: 'no-store',
      signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok) return {check: {state: 'unchecked'}, hash};
    return {check: lookup(await res.json(), hash), hash};
  } catch {
    return {check: {state: 'unchecked'}, hash};
  }
}
