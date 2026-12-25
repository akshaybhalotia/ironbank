// This proxy puts HTTPS in front of the test server, as the reverse proxy does
// in production. /__relay carries the requests of the engine tests on the
// device, with their own Cookie header. The fetch of a browser cannot set this
// header (each test device has its own cookie jar).
import https from "node:https";
import http from "node:http";
import { readFileSync } from "node:fs";
const certs = "/certs";
// These are the test controls for the browser tests on the phone (device/pw/):
// - Make only the iPhone offline.
// - Hold back requests.
// - Show a blank page. A test empties the profile from this page.
// - Clear the cookies (the session cookie is HttpOnly).
const state = { phoneOffline: false, routes: [], parked: new Map(), announced: new Set(), n: 0 };
/**
 * Tell if a request comes from the iPhone.
 *
 * @param req - The request.
 * @returns True if its user agent contains "iPhone".
 */
const isPhone = (req) => /iPhone/.test(req.headers["user-agent"] ?? "");
/**
 * Read all the body of a request.
 *
 * @param req - The request.
 * @returns The body, as text.
 */
const readBody = (req) => new Promise((r) => { const c = []; req.on("data", (x) => c.push(x)); req.on("end", () => r(Buffer.concat(c).toString())); });
/**
 * Send a value as JSON with the status 200.
 *
 * @param res - The response.
 * @param x - The value.
 */
const json = (res, x) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(x)); };
/**
 * Do the test control that the URL of a request names.
 *
 * @param req - The request.
 * @param res - The response.
 * @returns false if the URL names no test control. Else a value that is not
 *   false.
 */
async function control(req, res) {
  const body = req.method === "POST" ? JSON.parse((await readBody(req)) || "{}") : {};
  if (req.url === "/__offline") { state.phoneOffline = !!body.phone; return json(res, { ok: true }); }
  if (req.url === "/__route") {
    if (body.clear) { state.routes = []; for (const go of state.parked.values()) go(); state.parked.clear(); state.announced.clear(); }
    else state.routes.push(new RegExp(body.re, body.flags));
    return json(res, { ok: true });
  }
  if (req.url === "/__route/next") {
    if (!state.routes.length) return json(res, { cleared: true });
    const id = [...state.parked.keys()].find((k) => !state.announced.has(k));
    if (id) state.announced.add(id);
    return json(res, id ? { id } : {});
  }
  if (req.url === "/__route/continue") { const go = state.parked.get(body.id); state.parked.delete(body.id); go?.(); return json(res, { ok: !!go }); }
  if (req.url === "/__blank") { res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }); return res.end("<!doctype html><title>blank</title>"); }
  if (req.url === "/__clearcookies") {
    const names = (req.headers.cookie ?? "").split(";").map((c) => c.split("=")[0].trim()).filter(Boolean);
    res.writeHead(200, { "set-cookie": names.map((n) => `${n}=; Path=/; Max-Age=0; Secure`), "content-type": "application/json" });
    return res.end(JSON.stringify({ cleared: names.length }));
  }
  return false;
}

https.createServer({ cert: readFileSync(`${certs}/server.pem`), key: readFileSync(`${certs}/server-key.pem`) }, async (req, res) => {
  if (req.url.startsWith("/__") && req.url !== "/__relay") { if ((await control(req, res)) !== false) return; }
  if (state.phoneOffline && isPhone(req)) { req.socket.destroy(); return; }
  if (isPhone(req) && state.routes.some((r) => r.test(req.url))) {
    const id = `r${++state.n}`;
    await new Promise((go) => state.parked.set(id, go));
  }
  if (req.url === "/__relay" && req.method === "POST") {
    // The status, headers and cookies of the response go in one header. The
    // body of the response goes through as a stream (for live updates).
    const q = JSON.parse(await readBody(req));
    const up = http.request({ host: "127.0.0.1", port: 8000, path: q.path, method: q.method, headers: { ...q.headers, host: req.headers.host, origin: req.headers.origin ?? `https://${req.headers.host}`, "x-forwarded-proto": "https" } }, (r) => {
      const setCookie = [].concat(r.headers["set-cookie"] ?? []);
      const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !["set-cookie", "content-length", "transfer-encoding", "connection"].includes(k)).map(([k, v]) => [k, String(v)]));
      res.writeHead(200, { "content-type": "application/octet-stream", "x-relay": encodeURIComponent(JSON.stringify({ status: r.statusCode, headers, setCookie })), "cache-control": "no-store" });
      r.pipe(res);
    });
    up.on("error", () => { if (!res.headersSent) { res.writeHead(502); } res.end(); });
    res.on("close", () => up.destroy());
    up.end(q.body == null ? undefined : Buffer.from(q.body, "base64"));
    return;
  }
  const up = http.request({ host: "127.0.0.1", port: 8000, path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-proto": "https" } }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(up);
}).listen(8443, "0.0.0.0", () => console.log("proxy ready"));
