// The check that tells if a version of the app is a published ironbank release.
// The service worker of a version names the hash of each file that the app
// loads. It refuses all other files. Thus the hash of the service worker is
// identifies the full version. The check finds this hash in the list that
// each release adds to (README, "Checking the app's updates"). The version that
// runs now, which you already trust, does the check.
import {sha256hex} from './integrity.ts';
import {isRec} from './check.ts';

// build.ts sets this to the location of the list. If it is empty, the app
// never does the check.
declare const RELEASE_LIST: string;

export type Check =
  | {state: 'release'; version: string}
  | {state: 'not-release'}
  | {state: 'unchecked'}
  | {state: 'off'};

export const LIST = typeof RELEASE_LIST === 'string' ? RELEASE_LIST : '';

/**
 * Find the hash of a service worker in the list of releases.
 *
 * @param list - The list, as parsed JSON:
 *   { releases: [{ version, commit, published, client_sha256, sw_sha256 }] }.
 * @param hash - The SHA-256 of the script of the service worker, as hex.
 * @returns "release" and its version if the list has the hash, "not-release"
 *   if not, or "unchecked" if the list has no array of releases.
 */
export function lookup(list: unknown, hash: string): Check {
  const rows = isRec(list) ? list.releases : undefined;
  if (!Array.isArray(rows)) return {state: 'unchecked'};
  const version = rows
    .filter(isRec)
    .find(r => r.sw_sha256 === hash && typeof r.version === 'string')?.version;
  return typeof version === 'string'
    ? {state: 'release', version}
    : {state: 'not-release'};
}

/**
 * Get the script of a service worker, calculate its hash, and find the hash in
 * the list of releases.
 *
 * The request for the list does not send cookies or a referrer.
 *
 * @param scriptUrl - The URL of the script.
 * @param opts - `on` tells if the check is on. `list` is the URL of the list.
 *   `fetch` is the function that gets the files.
 * @returns The result of the check, and the hash if the script loaded. The
 *   result is "off" if the check is off or has no list. It is "unchecked" if a
 *   request or the parse does not succeed.
 */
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
