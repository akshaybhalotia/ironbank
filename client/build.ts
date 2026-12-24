// Bundle the app into dist/: the page, the database worker, the stylesheet, and SQLite's WebAssembly.
//   --gallery  also builds the component gallery into dist/gallery/ (bin/e2e tests it; the image never ships it)
//   --serve    then serves dist/ on port 8001 and rebuilds on every change, the HTML included (bin/gallery)
import * as esbuild from 'esbuild';
import {createHash} from 'node:crypto';
import {cp, readFile, readdir, rm, writeFile} from 'node:fs/promises';

const out = 'dist';
const gallery =
  process.argv.includes('--gallery') || process.argv.includes('--serve');
// Where each release adds its hashes, for checking updates (README, "Checking the app's updates"). A fork sets its
// own, or "off" to leave the check out; the test build gets one the browser tests answer.
const listSetting =
  process.env.IRONBANK_RELEASE_LIST ||
  (gallery
    ? 'https://releases.example.test/releases.json'
    : 'https://akshaybhalotia.github.io/ironbank/releases.json');
const releaseList = listSetting === 'off' ? '' : listSetting;

// Icons (Lucide's, and ours) and illustrations are inlined as text (ui/elements.ts); other SVGs, used from CSS, are files.
const svgText: esbuild.Plugin = {
  name: 'svg-text',
  setup(b) {
    b.onLoad(
      {
        filter:
          /(assets[\\/](icons|illustrations)|lucide-static[\\/]icons)[\\/][^\\/]+\.svg$/,
      },
      async a => ({contents: await readFile(a.path, 'utf8'), loader: 'text'})
    );
  },
};

const options: esbuild.BuildOptions = {
  bundle: true,
  minify: true,
  sourcemap: true,
  target: 'es2023',
  logLevel: 'warning',
  format: 'esm',
  outdir: `${out}/assets`,
  entryPoints: [
    {in: 'src/main.ts', out: 'main'},
    {in: 'src/worker.ts', out: 'worker'},
    {in: 'src/sqlrun.ts', out: 'sqlrun'},
    {in: 'src/ui/app.css', out: 'app'},
    ...(gallery ? [{in: 'src/gallery.ts', out: 'gallery'}] : []),
  ],
  loader: {'.svg': 'file', '.woff2': 'file'},
  assetNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  plugins: [svgText],
  metafile: true,
  splitting: true, // the QR code and password strength load only on the screens that use them
  define: {
    IRONBANK_TEST: String(gallery),
    RELEASE_LIST: JSON.stringify(releaseList),
  }, // the test build (--gallery) also hands the browser tests `ironbank`
};

await rm(out, {recursive: true, force: true});
const {metafile} = await esbuild.build(options);
await cp(
  'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm',
  `${out}/assets/sqlite3.wasm`
);
await cp('index.html', `${out}/index.html`);
await cp('manifest.webmanifest', `${out}/manifest.webmanifest`); // installing to a Home Screen, with a placeholder icon
await cp('assets/app-icon', `${out}/icons`, {recursive: true});

// The service worker: kept files are everything but the password word lists and the SQL console's editor (they load
// on first use; an install may leave the console out), and its
// version is a hash of every file, so any change makes a new version that waits for Reload.
const lazy = new Set(
  Object.entries(metafile!.outputs)
    .filter(([, o]) =>
      Object.keys(o.inputs).some(
        i =>
          i.includes('@zxcvbn-ts') ||
          i.includes('@codemirror') ||
          i.includes('sql-formatter')
      )
    )
    .map(([p]) => p.replace(`${out}/`, '/'))
);
const files = (await readdir(`${out}/assets`))
  .map(f => `/assets/${f}`)
  .filter(f => !f.endsWith('.map') && !f.includes('/gallery') && !lazy.has(f));
const hash = createHash('sha256');
const hashes: Record<string, string> = {}; // every file the worker hands the app, so it can refuse a changed one
for (const f of [
  ...(await readdir(`${out}/assets`)).map(name => `/assets/${name}`).toSorted(),
  '/index.html',
]) {
  const bytes = await readFile(out + f);
  hash.update(f).update(bytes);
  hashes[f === '/index.html' ? '/' : f] = createHash('sha256')
    .update(bytes)
    .digest('hex');
}
await esbuild.build({
  entryPoints: ['src/sw.ts'],
  outfile: `${out}/sw.js`,
  bundle: true,
  minify: true,
  target: 'es2023',
  logLevel: 'warning',
  define: {
    VERSION: JSON.stringify(hash.digest('hex').slice(0, 16)),
    FILES: JSON.stringify(files),
    HASHES: JSON.stringify(hashes),
    STRICT: String(!gallery),
  },
});
await writeFile(`${out}/release-list.txt`, releaseList); // the server allows this address in the page's CSP
if (gallery) await cp('gallery.html', `${out}/gallery/index.html`);

if (process.argv.includes('--serve')) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  await ctx.serve({host: '0.0.0.0', port: 8001, servedir: out});
  setInterval(() => cp('gallery.html', `${out}/gallery/index.html`), 1000); // esbuild doesn't watch the HTML
  console.log(
    'Gallery: http://localhost:8001/gallery/ (rebuilds as you edit; Ctrl-C stops it)'
  );
}
