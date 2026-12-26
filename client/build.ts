// The build of the app into dist/: the page, the database worker, the
// stylesheet, and the WebAssembly of SQLite.
//   --gallery  also builds the component gallery into dist/gallery/. bin/e2e
//              tests it. The image never has it.
//   --serve    then serves dist/ on port 8001 and builds again after each
//              change, also for the HTML (bin/gallery).
import * as esbuild from 'esbuild';
import {createHash} from 'node:crypto';
import {cp, readFile, readdir, rm, writeFile} from 'node:fs/promises';

const out = 'dist';
const gallery =
  process.argv.includes('--gallery') || process.argv.includes('--serve');
// The list to which each release adds its hashes, for the check of updates
// (README, "Checking the app's updates"). A fork sets its own list, or "off" to
// remove the check. The test build gets a list that the browser tests answer.
const listSetting =
  process.env.TALLYBOUND_RELEASE_LIST ||
  (gallery
    ? 'https://releases.example.test/releases.json'
    : 'https://akshaybhalotia.github.io/tallybound/releases.json');
const releaseList = listSetting === 'off' ? '' : listSetting;

// Icons (from Lucide, and our own) and illustrations go into the code as text
// (ui/elements.ts). Other SVGs, which the CSS uses, are files.
/** The esbuild plugin that loads icons and illustrations as text. */
const svgText: esbuild.Plugin = {
  name: 'svg-text',
  /**
   * Tell esbuild to load the icon and illustration SVGs as text.
   *
   * @param b - The build.
   */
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
  // The QR code and the password strength load only on the screens that use
  // them.
  splitting: true,
  define: {
    TALLYBOUND_TEST: String(gallery),
    RELEASE_LIST: JSON.stringify(releaseList),
  }, // the test build (--gallery) also gives `tallybound` to the browser tests
};

await rm(out, {recursive: true, force: true});
const {metafile} = await esbuild.build(options);
await cp(
  'node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm',
  `${out}/assets/sqlite3.wasm`
);
await cp('index.html', `${out}/index.html`);
// For an install to a Home Screen, with the icons of the logo (design.md, The logo).
await cp('manifest.webmanifest', `${out}/manifest.webmanifest`);
await cp('assets/app-icon', `${out}/icons`, {recursive: true});

// The service worker. It keeps all the files but the password word lists and
// the editor of the SQL console. These load when the app first uses them, and
// an install can be without the console. The version of the worker is a hash
// of all the files. Thus each change makes a new version that waits for
// Reload.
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
// Each file that the worker gives to the app. Thus the worker can refuse a
// changed file.
const hashes: Record<string, string> = {};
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
// The server allows this address in the CSP of the page.
await writeFile(`${out}/release-list.txt`, releaseList);
if (gallery) await cp('gallery.html', `${out}/gallery/index.html`);

if (process.argv.includes('--serve')) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  await ctx.serve({host: '0.0.0.0', port: 8001, servedir: out});
  // esbuild does not watch the HTML.
  setInterval(() => cp('gallery.html', `${out}/gallery/index.html`), 1000);
  console.log(
    'Gallery: http://localhost:8001/gallery/ (rebuilds as you edit; Ctrl-C stops it)'
  );
}
