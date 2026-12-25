// The checks of the app updates (README, "Checking the app's updates").
// - The app checks a waiting version before Reload.
// - The app keeps the result for each version, for Settings.
// - The ID that each service worker reports identifies its version.
import {type Check, checkScript, LIST} from '../appcheck.ts';
import {saved} from './util.ts';
import * as readers from '../check.ts';

export type Kept = {check: Check; at: string};

/**
 * Tell if the update checks are on for this device.
 *
 * @returns True if the checks are on.
 */
export const checksOn = () => saved.get('appcheck.off') !== '1';
/**
 * Turn the update checks on or off for this device.
 *
 * @param on - True to turn the checks on.
 * @returns Undefined. `saved.set` gives no value.
 */
export const setChecks = (on: boolean) =>
  saved.set('appcheck.off', on ? null : '1');
/**
 * Tell if this build has the list of releases.
 *
 * @returns True if the list is not empty.
 */
export const hasList = () => LIST !== '';
/**
 * Get the time of the last warning about a version that is not a release.
 *
 * @returns The time, as ISO text, or null if there was no warning.
 */
export const lastWarned = () => saved.get('appcheck.warned');

/**
 * Ask a service worker for its version ID.
 *
 * @param w - The service worker, or null or undefined if there is none.
 * @returns The version ID. Null if there is no service worker, or if the
 *   service worker does not answer in 2 seconds (a version from before this
 *   check).
 */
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
 * Read a kept check, as this device saved it.
 *
 * @param v - The value, parsed from storage.
 * @returns The check and the time of the check.
 * @throws Malformed if the value is not a check.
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

/**
 * Read all the kept checks on this device.
 *
 * @returns The checks by version ID, or an empty object if the saved value is
 *   not correct.
 */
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

/**
 * Check the script of a service worker, and keep the result for its version.
 *
 * The device keeps the result only if the service worker gives its version.
 * It keeps the results of the last 5 versions. If the script is not a
 * release, the function also records the time of the warning.
 *
 * @param w - The service worker.
 * @returns The result of the check.
 */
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

/**
 * Get the check of the version that runs on this device.
 *
 * This is the check from the time when the device moved to this version.
 *
 * @returns The kept check, or null if this version never had a check.
 */
export async function thisVersion(): Promise<Kept | null> {
  const version = await askVersion(navigator.serviceWorker?.controller);
  return (version && kept()[version]) || null;
}
