// This script builds the device tests, for the page on a phone to import from
// a test build. The build holds these items:
// - The Node tests of the client (test/*.test.ts), bundled for Safari. Shims
//   (device/shims/) replace the parts of Node that the tests use.
// - The runner.
// - The one-off checks.
import * as esbuild from 'esbuild';
import {cp, mkdir, readFile, readdir, rm} from 'node:fs/promises';

const out = 'dist/assets/device';
// The checks of doc comments and names are Node tools for this repository.
// They are not app code, thus they do not go on the phone.
const NODE_ONLY = ['check_docs.test.ts', 'check_names.test.ts'];
const tests = (await readdir('test')).filter(
  f => f.endsWith('.test.ts') && !NODE_ONLY.includes(f)
);
const checks = (await readdir('device')).filter(
  f => f.endsWith('.ts') && !['build.ts'].includes(f)
);

// These are the files that the tests read from the disk. The build puts their
// text in the code. `readFileSync` finds a file by the end of its path.
const files: Record<string, string> = {};
for (const f of [
  '../spec/vectors/wire-v1.json',
  '../spec/vectors/rules-v1.json',
  'src/ui/tokens.css',
  'src/content.ts',
])
  files[f.replace(/^\.\.\//, '')] = await readFile(f, 'utf8');

const node: esbuild.Plugin = {
  name: 'node-for-safari',
  /**
   * Replace the Node modules that the tests use with the shims for Safari.
   *
   * The function also changes test/helpers.ts to send its requests through
   * the relay.
   *
   * @param b - The build, from esbuild.
   */
  setup(b) {
    b.onResolve({filter: /^node:test$/}, () => ({
      path: new URL('shims/test.ts', import.meta.url).pathname,
    }));
    b.onResolve({filter: /^node:assert(\/strict)?$/}, () => ({
      path: new URL('shims/assert.ts', import.meta.url).pathname,
    }));
    b.onResolve({filter: /^node:fs$/}, () => ({
      path: 'fs',
      namespace: 'device-fs',
    }));
    b.onLoad({filter: /.*/, namespace: 'device-fs'}, () => ({
      contents: `const files = ${JSON.stringify(files)};
export function readFileSync(url) { const p = String(url); const k = Object.keys(files).find((f) => p.endsWith(f)); if (!k) throw new Error("not inlined for the device: " + p); return files[k]; }`,
      loader: 'js',
    }));
    // The fetch of a browser cannot send a Cookie header or show Set-Cookie.
    // Thus the cookie jar of each test device goes through the relay.
    b.onLoad({filter: /test[\\/]helpers\.ts$/}, async a => {
      let s = await readFile(a.path, 'utf8');
      /**
       * Replace one part of test/helpers.ts.
       *
       * Whitespace in `from` matches any whitespace, or none. Thus the
       * formatter can wrap the lines of helpers.ts again.
       *
       * @param from - The code to find. It must occur one time.
       * @param to - The code to put in its place.
       * @throws Error if `from` occurs zero times or more than one time,
       *   because test/helpers.ts changed.
       */
      const swap = (from: string, to: string) => {
        const pattern = new RegExp(
          from
            .replace(/\s+/g, '')
            .split('')
            .map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('\\s*'),
          'g'
        );
        if ((s.match(pattern) ?? []).length !== 1)
          throw new Error(
            `device/build.ts: test/helpers.ts changed, update the swap for: ${from}`
          );
        s = s.replace(pattern, to);
      };
      swap(
        'const res = await fetch(url, {...init, headers}).catch(() => fetch(url, {...init, headers}));',
        'const res = await (globalThis as any).relayFetch(url, {...init, headers});'
      );
      swap('res.headers.getSetCookie()', '(res as any).setCookies');
      return {contents: s, loader: 'ts'};
    });
  },
};

await rm(out, {recursive: true, force: true});
await mkdir(out, {recursive: true});
await esbuild.build({
  bundle: true,
  format: 'esm',
  target: 'es2023',
  splitting: true,
  outdir: out,
  logLevel: 'warning',
  plugins: [node],
  entryPoints: [
    ...tests.map(f => ({
      in: `test/${f}`,
      out: `tests/${f.replace(/\.test\.ts$/, '')}`,
    })),
    ...checks.map(f => ({in: `device/${f}`, out: f.replace(/\.ts$/, '')})),
  ],
  inject: ['device/shims/prelude.ts'],
  define: {TALLYBOUND_TEST: 'true'},
  chunkNames: 'chunks/[name]-[hash]',
});
for (const dir of ['', '/chunks', '/tests'])
  await cp(
    'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm',
    `${out}${dir}/sqlite3.wasm`
  );
console.log(`built ${tests.length} test files and ${checks.length} checks`);
