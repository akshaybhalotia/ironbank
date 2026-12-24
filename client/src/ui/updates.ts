// Updates: a waiting version is checked before Reload, and each version's result is kept for Settings (README,
// "Checking the app's updates"). Versions are told apart by the id each service worker reports.
import {type Check, checkScript, LIST} from '../appcheck.ts';
import {saved} from './util.ts';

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
    ch.port1.onmessage = m => done(typeof m.data === 'string' ? m.data : null);
    setTimeout(() => done(null), 2000);
    w.postMessage('version', [ch.port2]);
  });
}

const kept = (): Record<string, Kept> => {
  try {
    return JSON.parse(saved.get('appcheck.versions') ?? '{}');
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
