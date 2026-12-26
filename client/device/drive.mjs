// This script controls Safari on an iPhone on USB, from the Mac. It uses
// ios_webkit_debug_proxy (Web Inspector over USB) and no other tools.
// It finds the tab on the screen, opens the test server, and runs the code of
// a module in that tab.
//
// To run the tests of the client on the phone:
//
//   node client/device/drive.mjs <server url> tests [file,file,…] [name regex]
//
// To run a one-off check (device/*.ts):
//
//   node client/device/drive.mjs <server url> check <module> [args json]
const [base, mode = "tests", which = "", only = ""] = process.argv.slice(2);
const INSPECTOR = process.env.IWDP ?? "http://localhost:9222";

/**
 * Connect to a page of the inspector, and find the target of the page.
 *
 * @param n - The number of the page in the list of the inspector.
 * @returns The socket, a function `send` for a protocol command, and a
 *   function `value` for the value of an expression.
 * @throws The error event of the socket if the socket cannot open.
 */
async function connect(n) {
  const sock = new WebSocket(`${INSPECTOR.replace(/^http/, "ws")}/devtools/page/${n}`);
  let target = null, inner = 0;
  const waiting = new Map();
  sock.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.method === "Target.targetCreated") target ??= m.params.targetInfo.targetId; if (m.method === "Target.dispatchMessageFromTarget") { const x = JSON.parse(m.params.message); waiting.get(x.id)?.(x); waiting.delete(x.id); } });
  await new Promise((r, no) => { sock.addEventListener("open", r); sock.addEventListener("error", no); });
  await new Promise((r) => setTimeout(r, 800));
  /**
   * Send a protocol command to the target.
   *
   * @param method - The name of the command, for example `Runtime.evaluate`.
   * @param params - The parameters of the command.
   * @param ms - The time to wait for the answer, in ms.
   * @returns The answer of the target. It is rejected if there is no target
   *   or no answer in time.
   */
  const send = (method, params = {}, ms = 15_000) => new Promise((res, no) => {
    if (!target) { no(new Error("no target")); return; }
    const i = ++inner;
    const t = setTimeout(() => { waiting.delete(i); no(new Error(`${method}: no answer`)); }, ms);
    waiting.set(i, (x) => { clearTimeout(t); res(x); });
    sock.send(JSON.stringify({ id: i, method: "Target.sendMessageToTarget", params: { targetId: target, message: JSON.stringify({ id: i, method, params }) } }));
  });
  /**
   * Evaluate an expression in the page with `Runtime.evaluate`.
   *
   * @param expression - The JavaScript expression.
   * @returns The value of the expression.
   * @throws Error if the expression throws.
   */
  const value = async (expression) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true }); if (r.result?.wasThrown) throw new Error(JSON.stringify(r.result.result)); return r.result?.result?.value; };
  return { sock, send, value };
}

/**
 * Find the tab that Safari shows: the tab whose page answers and is visible.
 *
 * @returns The connection to that tab.
 * @throws Error if no tab is visible.
 */
async function visibleTab() {
  const tabs = await (await fetch(`${INSPECTOR}/json`)).json();
  for (let n = 1; n <= tabs.length; n++) {
    try {
      const c = await connect(n);
      const v = await c.value("document.visibilityState").catch(() => null);
      if (v === "visible") return c;
      c.sock.close();
    } catch {}
  }
  throw new Error("no visible Safari tab: unlock the phone and bring Safari to the front");
}

/**
 * Wait for a time.
 *
 * @param ms - The time, in ms.
 * @returns A promise that resolves after the time.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = await visibleTab();
await c.send("Page.navigate", { url: `${base}/` });
for (let i = 0; i < 60; i++) { await sleep(500); if (await c.value("document.readyState === 'complete' && typeof tallybound !== 'undefined'").catch(() => false)) break; }
// Load the test build each time. Thus remove the service workers and the
// caches, so that no copy from the service worker stays.
await c.value(`(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); for (const k of await caches.keys()) await caches.delete(k); })(), 0`);

if (mode === "check") {
  await c.value(`window.__check = null; import("/assets/device/${which}.js").then((m) => m.run(${only || "undefined"})).then((v) => { window.__check = JSON.stringify({ ok: v }); }, (e) => { window.__check = JSON.stringify({ error: String(e && e.stack || e) }); }), 0`);
  for (;;) { await sleep(1000); const v = await c.value("window.__check"); if (v) { console.log(v); break; } }
  process.exit(0);
}

const files = which ? which.split(",") : (await (await fetch(`${base}/assets/device/tests/`).catch(() => null))?.text().catch(() => "")) || "";
const list = Array.isArray(files) ? files : which.split(",").filter(Boolean);
await c.value(`window.deviceState = null; import("/assets/device/runner.js").then((m) => m.start(${JSON.stringify(list)}, ${JSON.stringify(only || undefined)})), 0`);
let shown = 0, last = Date.now();
const t0 = Date.now();
for (;;) {
  await sleep(2000);
  let s;
  try { s = await c.value(`JSON.stringify(window.deviceState && { done: window.deviceState.done, current: window.deviceState.current, results: window.deviceState.results.slice(${shown}), unhandled: window.deviceState.unhandled })`); } catch (e) { console.log(`(lost the page: ${e.message})`); process.exit(2); }
  if (!s) continue;
  const st = JSON.parse(s);
  for (const r of st.results) {
    shown++;
    last = Date.now();
    const mark = r.status === "pass" ? "✔" : r.status === "skip" ? "-" : "✖";
    console.log(`${mark} ${r.file} › ${r.name} (${r.ms} ms)${r.status === "fail" ? `\n    ${r.error.replaceAll("\n", "\n    ")}` : r.status === "skip" ? ` [${r.error}]` : ""}`);
  }
  if (st.done) {
    const all = JSON.parse(await c.value("JSON.stringify(window.deviceState.results.map((r) => r.status))"));
    /**
     * Count the results that have a status.
     *
     * @param k - The status: "pass", "fail" or "skip".
     * @returns The number of results with that status.
     */
    const count = (k) => all.filter((x) => x === k).length;
    console.log(`ℹ pass ${count("pass")}\nℹ fail ${count("fail")}\nℹ skipped ${count("skip")}\nℹ duration ${Math.round((Date.now() - t0) / 1000)} s`);
    if (st.unhandled.length) console.log(`ℹ unhandled rejections:\n  ${st.unhandled.join("\n  ")}`);
    process.exit(count("fail") ? 1 : 0);
  }
  if (Date.now() - last > 300_000) { console.log(`(nothing for 5 min, at ${st.current})`); last = Date.now(); }
}
