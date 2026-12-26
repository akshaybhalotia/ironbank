// The service worker.
// - It keeps the files of the app on the device. Thus the app opens offline and
//   loads quickly.
// - A new version waits until someone taps Reload. Then each tab reloads into
//   the new version.
// - Notifications show built-in text for the types that it knows, and a
//   general text for all other types.
// - It never touches /api/. Data goes through the engine, encrypted.
// - Before it gives a file to the app, it compares the file with the hashes of
//   this version (README, "Checking the app's updates").
import {sha256hex} from './integrity.ts';
import {isRec} from './check.ts';

declare const VERSION: string; // build.ts sets this: a hash of all the files
// build.ts sets this: the files to keep from the start. (The password word
// lists load when the app uses them.)
declare const FILES: string[];
// build.ts sets this: the SHA-256 of each file. "/" is the page.
declare const HASHES: Record<string, string>;
// build.ts sets this. If it is true, the worker refuses a file that has no
// hash. It is true for all builds but the test build.
declare const STRICT: boolean;

type Ev = {
  waitUntil(p: Promise<unknown>): void;
  respondWith(r: Promise<Response>): void;
  request: Request;
  data: unknown;
  ports?: MessagePort[];
  notification: {close(): void};
};
type Scope = {
  addEventListener(
    type: 'push',
    listener: (e: Ev & {data: {json(): unknown} | null}) => void
  ): void;
  addEventListener(type: string, listener: (e: Ev) => void): void;
  skipWaiting(): Promise<void>;
  registration: {
    showNotification(title: string, options: object): Promise<void>;
  };
  clients: {
    matchAll(o: object): Promise<
      Array<{
        focus(): Promise<unknown>;
        postMessage(m: unknown, transfer?: unknown[]): void;
      }>
    >;
    openWindow(url: string): Promise<unknown>;
  };
  location: Location;
};

/**
 * Tell if the global scope is the scope of a service worker.
 *
 * @param g - The global scope.
 * @returns True if it has the registration and skipWaiting of a service worker.
 */
function isScope(g: object): g is Scope {
  return 'registration' in g && 'skipWaiting' in g;
}

/**
 * Get the global scope of this service worker.
 *
 * @returns The scope.
 * @throws Error if this script does not run as a service worker.
 */
function scope(): Scope {
  const g: object = globalThis;
  if (!isScope(g)) throw new Error('not a service worker');
  return g;
}
const sw = scope();
const CACHE = `tallybound-${VERSION}`;
// The icon of each notification: the logo (design.md, The logo).
const ICON = '/icons/icon-192.png';

/**
 * Get a file from the server, and give it to the app only if it is a file of
 * this version.
 *
 * The worker refuses a changed file, and never runs it.
 *
 * @param request - The request, or its URL.
 * @param path - The path of the file in the list of hashes.
 * @returns The response, or a 502 response if the file is not a file of this
 *   version.
 */
async function checked(
  request: Request | string,
  path: string
): Promise<Response> {
  const res = await fetch(request);
  const want = HASHES[path];
  if (!res.ok || (!want && !STRICT)) return res;
  const body = await res.arrayBuffer();
  if (!want || (await sha256hex(body)) !== want)
    return new Response(`${path} is not this version of Tallybound's.`, {
      status: 502,
    });
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

// A file that does not pass the check stops the install. Thus that version
// never takes control.
sw.addEventListener('install', e =>
  e.waitUntil(
    caches.open(CACHE).then(c =>
      Promise.all(
        ['/', ...FILES].map(async f => {
          const res = await checked(f, f);
          if (!res.ok) throw new Error(`${f}: ${res.status}`);
          await c.put(f, res);
        })
      )
    )
  )
);
sw.addEventListener('activate', e =>
  e.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
      )
  )
);
sw.addEventListener('message', e => {
  if (e.data === 'update') void sw.skipWaiting(); // the Reload of the page
  // Which version this is, for the check of the page.
  if (e.data === 'version') e.ports?.[0]?.postMessage(VERSION);
});

sw.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (
    e.request.method !== 'GET' ||
    url.origin !== sw.location.origin ||
    url.pathname.startsWith('/api/')
  )
    return;
  if (e.request.mode === 'navigate') {
    // The gallery and the user guide are pages of their own, not the app.
    if (/^\/(gallery\/|docs(\/|$))/.test(url.pathname)) return;
    e.respondWith(
      caches.match('/').then(page => page ?? checked(e.request, '/'))
    ); // each path of the app is the same page
    return;
  }
  if (!url.pathname.startsWith('/assets/')) return;
  e.respondWith(
    caches.match(e.request).then(
      kept =>
        kept ??
        checked(e.request, url.pathname).then(async res => {
          if (res.ok)
            // A file that loads when the app first uses it.
            await (await caches.open(CACHE)).put(e.request, res.clone());
          return res;
        })
    )
  );
});

// A push has no details that the server can read. These are the only texts
// that the worker shows (protocol.md, Push notifications).
const TEXTS: Record<string, string> = {
  'join-waiting':
    'Someone asked to join one of your workspaces. Open Tallybound to let them in.',
  'member-joined': 'Someone joined one of your households.',
  'let-in': 'An earner let you in to a household.',
  'invite-cancelled': 'Someone canceled the invite that you used.',
  'device-waiting': 'A new device waits for your approval.',
  'device-signed-out': 'One of your devices was signed out.',
  'role-changed': 'Your role in one of your households changed.',
  removed: 'An earner removed you from one of your households.',
  'entry-changed':
    'Someone changed one of your entries. Open Tallybound to see which.',
  'entry-deleted':
    'Someone deleted one of your entries. Open Tallybound to see which.',
  'entry-restored':
    'Someone restored one of your entries. Open Tallybound to see which.',
};
// For a type from a newer server. The worker must show a notification.
const GENERAL = 'Something changed in Tallybound. Open it to see what.';
// For a sealed alert when no Tallybound tab is open to read it. This worker holds
// no keys (answer 15a), and does not know the kind of the alert.
const SEALED =
  'There is news from one of your workspaces. Open Tallybound to see it.';

sw.addEventListener('push', e => {
  let got: unknown = {};
  try {
    got = e.data?.json() ?? {};
  } catch {
    // The worker cannot read it. It shows the general text.
  }
  const data = isRec(got) ? got : {};
  const type = typeof data.t === 'string' ? data.t : '';
  if (type === 'reminder' && typeof data.sealed === 'string') {
    e.waitUntil(sealed(data.sealed));
    return;
  }
  e.waitUntil(
    sw.registration.showNotification('Tallybound', {
      icon: ICON,
      body: TEXTS[type] ?? GENERAL,
      tag: TEXTS[type] ? type : 'general',
    })
  );
});

/**
 * Show the notification for a sealed text.
 *
 * An open tab opens the sealed text and checks who signed it. A text that does
 * not pass the check shows the general text.
 *
 * @param text - The sealed text.
 */
async function sealed(text: string): Promise<void> {
  const tab = (await sw.clients.matchAll({type: 'window'}))[0];
  const read =
    tab &&
    (await new Promise<{title: string; body: string} | null | undefined>(
      done => {
        const ch = new MessageChannel();
        ch.port1.addEventListener('message', m => done(m.data));
        ch.port1.start(); // as onmessage does when you set it
        // A tab that does not answer is the same as no tab.
        setTimeout(() => done(undefined), 5000);
        tab.postMessage({t: 'alert', sealed: text}, [ch.port2]);
      }
    ));
  if (read)
    return sw.registration.showNotification(read.title, {
      body: read.body,
      icon: ICON,
    });
  return sw.registration.showNotification('Tallybound', {
    icon: ICON,
    body: read === null ? GENERAL : SEALED,
    tag: read === null ? 'general' : 'sealed',
  });
}

// Open Notifications, which has the details that the alert cannot carry.
sw.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    sw.clients.matchAll({type: 'window'}).then(open => {
      if (!open[0]) return sw.clients.openWindow('/notifications');
      open[0].postMessage('open-notifications', []);
      return open[0].focus();
    })
  );
});
