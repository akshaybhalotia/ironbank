// Notifications on this device: the permission of the browser and the push
// subscription. The engine registers the push subscription with the server.
// The notifications do not contain details. The service worker shows text that
// is in its code (sw.ts).
// On an iPhone, the browser gives push only after tallybound is on the Home
// Screen.
import {call} from './util.ts';

export type PushState = 'on' | 'off' | 'blocked' | 'unavailable';

/**
 * Decode base64url text to bytes.
 *
 * @param s - The base64url text.
 * @returns The bytes.
 */
const bytes = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c =>
    c.charCodeAt(0)
  );

/**
 * Get the service worker registration, if this browser can show notifications.
 *
 * @returns The registration when the service worker is ready. Null if the
 *   browser does not have service workers, `PushManager` or `Notification`.
 */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  )
    return null;
  return navigator.serviceWorker.ready;
}

// The app asks for the push subscription only with permission. Without
// permission, there is no push subscription to find. Also, the ask made the
// WebKit of the test browser reload the page.
// The app keeps a flag in the storage of the tab during each ask. If the page
// finds the flag at load, the last ask reloaded the page. Thus this tab stops
// the asks, and does not loop.
// Callers at the same time share one ask.
const ASKING = 'asking-push';
/**
 * Run a function that uses storage, and give a default value if it throws.
 *
 * @param f - The function.
 * @param otherwise - The value to give if the function throws.
 * @returns The value of the function, or `otherwise` if it throws.
 */
const quietly = <T>(f: () => T, otherwise: T): T => {
  try {
    return f();
  } catch {
    return otherwise;
  }
}; // for a browser with no storage
const reloadedWhileAsking = quietly(
  () => sessionStorage.getItem(ASKING) !== null,
  false
);
let asking: Promise<PushSubscription | null> | null = null;

/**
 * Get the push subscription of this browser.
 *
 * @returns The push subscription, or null if there is none. It is also null
 *   without permission, or if the last ask reloaded this page.
 */
function subscription(): Promise<PushSubscription | null> {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted' ||
    reloadedWhileAsking
  )
    return Promise.resolve(null);
  return (asking ??= (async () => {
    quietly(() => sessionStorage.setItem(ASKING, '1'), undefined);
    try {
      return (
        (await (await registration())?.pushManager.getSubscription()) ?? null
      );
    } finally {
      quietly(() => sessionStorage.removeItem(ASKING), undefined);
      asking = null;
    }
  })());
}

/**
 * Find the state of the notifications on this device.
 *
 * @returns "unavailable" if the browser cannot show notifications, "blocked"
 *   if the browser blocks them, "on" if there is a push subscription, or "off"
 *   if not.
 */
export async function pushState(): Promise<PushState> {
  if (!(await registration())) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  return (await subscription()) ? 'on' : 'off';
}

/**
 * Turn on the notifications on this device.
 *
 * The function gets the permission and a push subscription. Then it registers
 * the push subscription with the server.
 *
 * @throws Error if this browser cannot show notifications, or if the browser
 *   does not give the permission.
 */
export async function turnOn(): Promise<void> {
  const reg = await registration();
  if (!reg)
    throw new Error('This browser cannot show notifications from tallybound');
  if ((await Notification.requestPermission()) !== 'granted')
    throw new Error(
      "This browser's settings block notifications from tallybound"
    );
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: bytes(await call('pushKey')),
  });
  await call('savePushSubscription', {...sub.toJSON()});
}

/**
 * Turn off the notifications on this device.
 *
 * The function removes the push subscription from the server, and then from
 * this browser.
 */
export async function turnOff(): Promise<void> {
  await call('removePushSubscription');
  await forget();
}

/**
 * Remove only the push subscription of this browser.
 *
 * At sign-out, the engine already removed the copy on the server.
 */
export async function forget(): Promise<void> {
  await (await subscription())?.unsubscribe();
}

/**
 * Send the push subscription of this browser to the server again.
 *
 * After a new sign-in on this device, the server knows this device as a new
 * device. Thus the server must get the push subscription again. If the request
 * fails, the function ignores the error.
 */
export async function keepRegistered(): Promise<void> {
  const sub = await subscription();
  if (sub)
    await call('savePushSubscription', {...sub.toJSON()}).catch(() => {});
}
