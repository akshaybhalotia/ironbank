// Runs the bundled Node tests in this page, one at a time, keeping results on window.deviceState for the Mac to read.
import type {Case} from './shims/test.ts';

type Result = {
  file: string;
  name: string;
  status: 'pass' | 'fail' | 'skip';
  ms: number;
  error?: string;
};
type State = {
  done: boolean;
  results: Result[];
  current: string;
  unhandled: string[];
};
declare global {
  /** The run's progress and results, for device/drive.mjs to read. */
  var deviceState: State | undefined;
}
const LIMIT = 180_000; // a test that runs longer on the phone fails

export function start(files: string[], only?: string): string {
  const state: State = {
    done: false,
    results: [],
    current: '',
    unhandled: [],
  };
  globalThis.deviceState = state;
  addEventListener('unhandledrejection', e =>
    state.unhandled.push(`${state.current}: ${String(e.reason)}`)
  );
  void (async () => {
    const pattern = only ? new RegExp(only) : null;
    for (const file of files) {
      const cases: Case[] = [];
      globalThis.deviceCases = cases;
      globalThis.deviceFile = file;
      try {
        await import(`/assets/device/tests/${file}.js`);
      } catch (e) {
        state.results.push({
          file,
          name: '(loading the file)',
          status: 'fail',
          ms: 0,
          error: String((e instanceof Error ? e.stack : undefined) ?? e),
        });
        continue;
      }
      for (const c of cases) {
        if (pattern && !pattern.test(c.name)) continue;
        state.current = `${file} › ${c.name}`;
        if (c.skip) {
          state.results.push({
            file,
            name: c.name,
            status: 'skip',
            ms: 0,
            error: c.skip,
          });
          continue;
        }
        const t = performance.now();
        try {
          await Promise.race([
            c.fn(),
            new Promise((resolve, reject) =>
              setTimeout(
                () => reject(new Error(`over ${LIMIT / 1000} s on the device`)),
                LIMIT
              )
            ),
          ]);
          state.results.push({
            file,
            name: c.name,
            status: 'pass',
            ms: Math.round(performance.now() - t),
          });
        } catch (e) {
          const err = e instanceof Error ? e : undefined;
          state.results.push({
            file,
            name: c.name,
            status: 'fail',
            ms: Math.round(performance.now() - t),
            error: `${err?.message ?? String(e)}\n${(err?.stack ?? '').split('\n').slice(0, 6).join('\n')}`,
          });
        }
      }
    }
    state.done = true;
  })();
  return 'started';
}
