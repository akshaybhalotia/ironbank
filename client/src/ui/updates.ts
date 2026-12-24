// Updates: a waiting version is checked before Reload, and each version's result is kept for Settings (README,
// "Checking the app's updates"). Versions are told apart by the id each service worker reports.
import {type Check, checkScript, LIST} from '../appcheck.ts';
import {saved} from './util.ts';
import * as readers from '../check.ts';

export type Kept = {check: Check; at: string};

export const checksOn = () => saved.get('appcheck.off') !== '1';
export const setChecks = (on: boolean) =>
  saved.set('appcheck.off', on ? null : '1');
export const hasList = () => LIST !== '';
export const lastWarned = () => saved.get('appcheck.warned');

// A worker's version id; null from one that doesn't answer (a version from before this check).
export function askVersion(
  w: ServiceWorker | null | undefined
): Promise<string | null> {
  if (!w) return Promise.resolve(null);
  return new Promise(done => {
    const ch = new MessageChannel();
    ch.port1.addEventListener('message', m =>
      done(typeof m.data === 'string' ? m.data : null)
    );
    ch.port1.start();
    setTimeout(() => done(null), 2000);
    w.postMessage('version', [ch.port2]);
  });
}

/**
 * Read a kept check, as saved on this device.
 *
 * @param v - The value, parsed from storage.
 * @returns The check and when it was made.
 * @throws Malformed if it isn't a check.
 */
function readKept(v: unknown): Kept {
  const r = readers.rec(v, 'kept');
  const c = readers.rec(r.check, 'check');
  const state = readers.str(c.state, 'state');
  const check: Check =
    state === 'release'
      ? {state, version: readers.str(c.version, 'version')}
      : state === 'not-release' || state === 'unchecked' || state === 'off'
        ? {state}
        : {state: 'unchecked'};
  return {check, at: readers.str(r.at, 'at')};
}

const kept = (): Record<string, Kept> => {
  try {
    const all = readers.rec(
      JSON.parse(saved.get('appcheck.versions') ?? '{}'),
      'versions'
    );
    return Object.fromEntries(
      Object.entries(all).map(([k, x]) => [k, readKept(x)])
    );
  } catch {
    return {};
  }
};

export async function checkWorker(w: ServiceWorker): Promise<Check> {
  const [version, {check}] = await Promise.all([
    askVersion(w),
    checkScript(w.scriptURL, {on: checksOn()}),
  ]);
  const at = new Date().toISOString();
  if (version)
    saved.set(
      'appcheck.versions',
      JSON.stringify(
        Object.fromEntries(
          [...Object.entries(kept()), [version, {check, at}]].slice(-5)
        )
      )
    );
  if (check.state === 'not-release') saved.set('appcheck.warned', at);
  return check;
}

// This device's running version, as it was checked when the device moved onto it; null if it never was.
export async function thisVersion(): Promise<Kept | null> {
  const version = await askVersion(navigator.serviceWorker?.controller);
  return (version && kept()[version]) || null;
}
