// The device tests, for a phone's page to import from a test build: the client's Node tests (test/*.test.ts) bundled
// for Safari with stand-ins for what they take from Node (device/shims/), the runner, and the one-off checks.
import * as esbuild from 'esbuild';
import {cp, mkdir, readFile, readdir, rm} from 'node:fs/promises';

const out = 'dist/assets/device';
// The doc comment and name checks are Node tools for this repository, not app code: they stay off the phone.
const NODE_ONLY = ['check_docs.test.ts', 'check_names.test.ts'];
const tests = (await readdir('test')).filter(
  f => f.endsWith('.test.ts') && !NODE_ONLY.includes(f)
);
const checks = (await readdir('device')).filter(
  f => f.endsWith('.ts') && !['build.ts'].includes(f)
);

// Files the tests read from disk, inlined: readFileSync finds them by the end of their path.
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
    // A browser's fetch can't send a Cookie header or show Set-Cookie: each test device's jar goes through the relay.
    b.onLoad({filter: /test[\\/]helpers\.ts$/}, async a => {
      let s = await readFile(a.path, 'utf8');
      // Whitespace in `from` matches any whitespace, or none, so the formatter can rewrap helpers.ts.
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
        'const res = await (globalThis as any).__relayFetch(url, {...init, headers});'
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
  define: {IRONBANK_TEST: 'true'},
  chunkNames: 'chunks/[name]-[hash]',
});
for (const dir of ['', '/chunks', '/tests'])
  await cp(
    'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm',
    `${out}${dir}/sqlite3.wasm`
  );
console.log(`built ${tests.length} test files and ${checks.length} checks`);
