// The service worker. It keeps the app's files on the device, so the app opens offline and loads fast; a new version
// waits until someone taps Reload, then every tab reloads onto it; push notifications show built-in text for the
// types it knows and nothing else. It never touches /api/: data goes through the engine, encrypted.
declare const VERSION: string; // set by build.ts: a hash of every file
declare const FILES: string[]; // set by build.ts: what to keep from the start (the password word lists load when used)

type Ev = { waitUntil(p: Promise<unknown>): void; respondWith(r: Promise<Response>): void; request: Request; data: any; notification: { close(): void } };
const sw = globalThis as unknown as {
  addEventListener(type: string, listener: (e: Ev) => void): void;
  skipWaiting(): Promise<void>;
  registration: { showNotification(title: string, options: object): Promise<void> };
  clients: { matchAll(o: object): Promise<{ focus(): Promise<unknown> }[]>; openWindow(url: string): Promise<unknown> };
  location: Location;
};
const CACHE = `ironbank-${VERSION}`;

sw.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", ...FILES]))));
sw.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
sw.addEventListener("message", (e) => {
  if (e.data === "update") void sw.skipWaiting(); // the page's Reload
});

sw.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== sw.location.origin || url.pathname.startsWith("/api/")) return;
  if (e.request.mode === "navigate") {
    if (url.pathname.startsWith("/gallery/")) return;
    e.respondWith(caches.match("/").then((page) => page ?? fetch(e.request))); // every app path is the same page
    return;
  }
  if (!url.pathname.startsWith("/assets/")) return;
  e.respondWith(caches.match(e.request).then((kept) => kept ?? fetch(e.request).then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(e.request, res.clone()); // a file loaded on first use
    return res;
  })));
});

// Push carries no details the server could read; these are the only texts shown (protocol.md, D9).
const TEXTS: Record<string, string> = { "join-waiting": "Someone is waiting to join one of your workspaces. Open ironbank to let them in." };

sw.addEventListener("push", (e) => {
  let type = "";
  try {
    type = e.data?.json().t ?? "";
  } catch {
    // not ours
  }
  if (TEXTS[type]) e.waitUntil(sw.registration.showNotification("ironbank", { body: TEXTS[type], tag: type }));
});

sw.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(sw.clients.matchAll({ type: "window" }).then((open) => (open[0] ? open[0].focus() : sw.clients.openWindow("/"))));
});
