// Notifications on this device: the browser's permission and push subscription, registered with the server through
// the engine. Alerts carry no details; the service worker shows built-in text (sw.ts). On an iPhone, the browser
// offers push only once ironbank is on the Home Screen.
import {call} from './util.ts';

export type PushState = 'on' | 'off' | 'blocked' | 'unavailable';

const bytes = (s: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c =>
    c.charCodeAt(0)
  );

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  )
    return null;
  return navigator.serviceWorker.ready;
}

// Asked only with permission: without it there's none to find, and asking made the test browser's WebKit reload the
// page. A flag in the tab's storage spans each ask; found at load, the last ask reloaded the page, so this tab stops
// asking rather than loop. Callers at the same time share one ask.
const ASKING = 'asking-push';
const quietly = <T>(f: () => T, otherwise: T): T => {
  try {
    return f();
  } catch {
    return otherwise;
  }
}; // no storage
const reloadedWhileAsking = quietly(
  () => sessionStorage.getItem(ASKING) !== null,
  false
);
let asking: Promise<PushSubscription | null> | null = null;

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

export async function pushState(): Promise<PushState> {
  if (!(await registration())) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  return (await subscription()) ? 'on' : 'off';
}

export async function turnOn(): Promise<void> {
  const reg = await registration();
  if (!reg)
    throw new Error("This browser can't show notifications from ironbank");
  if ((await Notification.requestPermission()) !== 'granted')
    throw new Error(
      "Notifications are blocked for ironbank in this browser's settings"
    );
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: bytes(await call('pushKey')),
  });
  await call('savePushSubscription', {...sub.toJSON()});
}

export async function turnOff(): Promise<void> {
  await call('removePushSubscription');
  await forget();
}

// This browser's subscription only (signing out: the engine has already removed the server's copy).
export async function forget(): Promise<void> {
  await (await subscription())?.unsubscribe();
}

// After signing in again on this device, the server knows it as a new device: tell it the subscription again.
export async function keepRegistered(): Promise<void> {
  const sub = await subscription();
  if (sub)
    await call('savePushSubscription', {...sub.toJSON()}).catch(() => {});
}
