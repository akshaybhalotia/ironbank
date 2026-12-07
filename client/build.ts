// Bundle the app into dist/: the page, the database worker, and SQLite's WebAssembly.
import * as esbuild from "esbuild";
import { cp, rm } from "node:fs/promises";

const out = "dist";
const common = { bundle: true, minify: true, sourcemap: true, target: "es2023", logLevel: "warning" } as const;
await rm(out, { recursive: true, force: true });
await esbuild.build({ ...common, format: "esm", outdir: `${out}/assets`, entryPoints: ["src/main.ts", "src/worker.ts"] });
await cp("node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm", `${out}/assets/sqlite3.wasm`);
await cp("index.html", `${out}/index.html`);
