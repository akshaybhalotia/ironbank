// Runs the bundled Node tests in this page, one at a time, keeping results on window.__device for the Mac to read.
type Case = {
  name: string;
  file: string;
  skip: string | false;
  fn: () => unknown;
};
type Result = {
  file: string;
  name: string;
  status: 'pass' | 'fail' | 'skip';
  ms: number;
  error?: string;
};
const g = globalThis as any;
const LIMIT = 180_000; // a test that runs longer on the phone fails

export function start(files: string[], only?: string): string {
  const state = {
    done: false,
    results: [] as Result[],
    current: '',
    unhandled: [] as string[],
  };
  g.__device = state;
  addEventListener('unhandledrejection', e =>
    state.unhandled.push(
      `${state.current}: ${String((e as PromiseRejectionEvent).reason)}`
    )
  );
  void (async () => {
    const pattern = only ? new RegExp(only) : null;
    for (const file of files) {
      g.__cases = [];
      g.__file = file;
      try {
        await import(`/assets/device/tests/${file}.js`);
      } catch (e) {
        state.results.push({
          file,
          name: '(loading the file)',
          status: 'fail',
          ms: 0,
          error: String((e as Error)?.stack ?? e),
        });
        continue;
      }
      for (const c of g.__cases as Case[]) {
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
            new Promise((_, no) =>
              setTimeout(
                () => no(new Error(`over ${LIMIT / 1000} s on the device`)),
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
          const err = e as Error;
          state.results.push({
            file,
            name: c.name,
            status: 'fail',
            ms: Math.round(performance.now() - t),
            error: `${err?.message ?? e}\n${(err?.stack ?? '').split('\n').slice(0, 6).join('\n')}`,
          });
        }
      }
    }
    state.done = true;
  })();
  return 'started';
}
