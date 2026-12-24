// Argon2id on this device, as the app runs it (protocol.md, real-phone checks): time, and the memory ceiling.
import {ready, sodium, stretchPassword} from '../src/wire.ts';

export async function run(): Promise<Record<string, unknown>> {
  await ready;
  const salt = sodium.randombytes_buf(16);
  const ms = (f: () => void) => {
    const t = performance.now();
    f();
    return Math.round(performance.now() - t);
  };
  const app = [1, 2, 3].map(() =>
    ms(() =>
      stretchPassword(
        'a long enough test passphrase',
        salt,
        3,
        64 * 1024 * 1024
      )
    )
  );
  const ceiling: Record<string, string> = {};
  for (const mib of [256, 512, 1024, 2048]) {
    try {
      ceiling[`${mib} MiB`] =
        `${ms(() => stretchPassword('x', salt, 1, mib * 1024 * 1024))} ms`;
    } catch (e) {
      ceiling[`${mib} MiB`] = `refused: ${String(e).slice(0, 80)}`;
    }
  }
  return {
    '64 MiB, 3 passes (ms, three runs)': app,
    ceiling,
    threads: navigator.hardwareConcurrency,
  };
}
