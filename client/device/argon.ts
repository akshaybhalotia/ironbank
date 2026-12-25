// This check measures Argon2id on this device, as the app runs it (protocol.md,
// real-phone checks). It gives the time and the maximum memory (the ceiling).
import {ready, sodium, stretchPassword} from '../src/wire.ts';

/**
 * Time a function.
 *
 * @param f - The function.
 * @returns The time that the function used, in milliseconds, as an integer.
 */
function ms(f: () => void): number {
  const t = performance.now();
  f();
  return Math.round(performance.now() - t);
}

/**
 * Measure Argon2id on this device.
 *
 * The function runs the settings of the app (64 MiB, 3 passes) three times.
 * Then it tries 1 pass with 256, 512, 1024 and 2048 MiB, to find the ceiling.
 *
 * @returns The three times in ms, the time or the error for each memory size,
 *   and the number of threads of the device.
 */
export async function run(): Promise<Record<string, unknown>> {
  await ready;
  const salt = sodium.randombytes_buf(16);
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
