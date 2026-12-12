// Bundle the app into dist/: the page, the database worker, the stylesheet, and SQLite's WebAssembly.
//   --gallery  also builds the component gallery into dist/gallery/ (bin/e2e tests it; the image never ships it)
//   --serve    then serves dist/ on port 8001 and rebuilds on every change, the HTML included (bin/gallery)
import * as esbuild from "esbuild";
import { cp, readFile, rm } from "node:fs/promises";

const out = "dist";
const gallery = process.argv.includes("--gallery") || process.argv.includes("--serve");

// Icons and illustrations are inlined as text (ui/elements.ts); other SVGs, used from CSS, are files.
const svgText: esbuild.Plugin = {
  name: "svg-text",
  setup(b) {
    b.onLoad({ filter: /assets[\\/](icons|illustrations)[\\/][^\\/]+\.svg$/ }, async (a) => ({ contents: await readFile(a.path, "utf8"), loader: "text" }));
  },
};

const options: esbuild.BuildOptions = {
  bundle: true, minify: true, sourcemap: true, target: "es2023", logLevel: "warning", format: "esm", outdir: `${out}/assets`,
  entryPoints: [
    { in: "src/main.ts", out: "main" }, { in: "src/worker.ts", out: "worker" }, { in: "src/ui/app.css", out: "app" },
    ...(gallery ? [{ in: "src/gallery.ts", out: "gallery" }] : []),
  ],
  loader: { ".svg": "file", ".woff2": "file" }, assetNames: "[name]-[hash]", chunkNames: "[name]-[hash]", plugins: [svgText],
  splitting: true, // the QR code and password strength load only on the screens that use them
  define: { IRONBANK_TEST: String(gallery) }, // the test build (--gallery) also hands the browser tests `ironbank`
};

await rm(out, { recursive: true, force: true });
await esbuild.build(options);
await cp("node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm", `${out}/assets/sqlite3.wasm`);
await cp("index.html", `${out}/index.html`);
if (gallery) await cp("gallery.html", `${out}/gallery/index.html`);

if (process.argv.includes("--serve")) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  await ctx.serve({ host: "0.0.0.0", port: 8001, servedir: out });
  setInterval(() => cp("gallery.html", `${out}/gallery/index.html`), 1000); // esbuild doesn't watch the HTML
  console.log("Gallery: http://localhost:8001/gallery/ (rebuilds as you edit; Ctrl-C stops it)");
}
