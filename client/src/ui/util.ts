// Shared items for the screens. The file holds the call to the engine, some
// settings for each device, and functions that make words.
import {html, nothing, type TemplateResult} from 'lit';
import {tallybound} from '../tallybound.ts';
import {day, sentence} from './words.ts';

export {day, sentence} from './words.ts';
export const call = tallybound.call;

/**
 * Make a reader for the state of one screen.
 *
 * The state stays while the path stays the same (as `app.view` does).
 *
 * @param make - The function that makes the state for a new path.
 * @returns A function that gives the state for the open path of the app.
 */
export function screenState<T extends object>(
  make: () => T
): (app: {view: object}) => T {
  const states = new WeakMap<object, T>();
  return app => {
    let s = states.get(app.view);
    if (!s) {
      s = make();
      states.set(app.view, s);
    }
    return s;
  };
}

/**
 * Run the load of a screen one time each time the screens reload.
 *
 * `app.generation` tells when the screens reload.
 * Each load function catches its own failure.
 *
 * @param v - The state of the screen. It keeps the generation of the last load.
 * @param app - The app.
 * @param load - The function that loads the data of the screen.
 */
export function loadOnce(
  v: {loaded?: number},
  app: {generation: number},
  load: () => void
): void {
  if (v.loaded === app.generation) return;
  v.loaded = app.generation;
  load();
}

/**
 * Ask the engine again when the key or the generation of the app changes.
 *
 * Then the function shows the screen again with the answer.
 * If the load fails, the failure becomes the error of the page, unless
 * `quiet` is true.
 * This is the "load when the key changes" of the screens (review C.1.6).
 *
 * @param app - The app.
 * @param v - The state of the screen. It keeps the last key.
 * @param key - The key of the data.
 * @param load - The function that asks the engine.
 * @param put - The function that keeps the answer.
 * @param quiet - True if a failure must not show an error.
 */
export function loadKeyed<T>(
  app: {generation: number; error?: string | null; requestUpdate(): void},
  v: {key?: string},
  key: string,
  load: () => Promise<T>,
  put: (x: T) => void,
  quiet = false
): void {
  const k = `${key}:${app.generation}`;
  if (v.key === k) return;
  v.key = k;
  void load().then(
    x => {
      put(x);
      app.requestUpdate();
    },
    (e: unknown) => {
      if (!quiet) {
        app.error = sentence(e);
        app.requestUpdate();
      }
    }
  );
}

// Values that each device keeps, only to help the user.
// The app works without them (private windows, cleared storage).
export const saved = {
  /**
   * Get a value that this device keeps.
   *
   * @param key - The name of the value, without the "tallybound." prefix.
   * @returns The value, or `null` if there is no value or no storage.
   */
  get(key: string): string | null {
    try {
      return localStorage.getItem(`tallybound.${key}`);
    } catch {
      return null;
    }
  },
  /**
   * Keep a value on this device, or remove it.
   *
   * If the browser has no storage, the function does nothing.
   *
   * @param key - The name of the value, without the "tallybound." prefix.
   * @param value - The value, or `null` to remove the value.
   */
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(`tallybound.${key}`);
      else localStorage.setItem(`tallybound.${key}`, value);
    } catch {
      // The device does not keep the value.
    }
  },
};

/**
 * Find the type of this device.
 *
 * Text such as "Name for this phone" uses the word.
 *
 * @returns "phone", "tablet" or "laptop".
 */
export function deviceWord(): string {
  const ua = navigator.userAgent;
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  return /iPhone|Android|Mobile/i.test(ua) ? 'phone' : 'laptop';
}

/**
 * Make a first name for this device. The owner of the device can change it.
 *
 * @returns The name, for example "Phone" or "Laptop (Firefox)".
 */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Firefox\//.test(ua)
    ? 'Firefox'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : '';
  const word = deviceWord();
  const name = word.charAt(0).toUpperCase() + word.slice(1);
  return word === 'laptop' && browser ? `${name} (${browser})` : name;
}

/**
 * Make the button that shows or hides the password in the field next to it.
 *
 * @param v - The state of the form. `v.show` is true if the password shows.
 * @param app - The app, which shows the screen again.
 * @returns The button.
 */
export const showToggle = (
  v: {show?: boolean},
  app: {requestUpdate(): void}
): TemplateResult =>
  html`<button type="button" class="link" @click=${() => {
    v.show = !v.show;
    app.requestUpdate();
  }}>${v.show ? 'Hide' : 'Show'}</button>`;

/**
 * Mark the first place in the text that contains the search text.
 *
 * @param text - The text.
 * @param q - The search text.
 * @returns The text with the mark, or the text without a change if it does not
 *   contain the search text.
 */
export function marked(text: string, q: string): TemplateResult | string {
  const i = text.toLowerCase().indexOf(q.trim().toLowerCase());
  return q.trim() && i >= 0
    ? html`${text.slice(0, i)}<mark>${text.slice(i, i + q.trim().length)}</mark>${text.slice(i + q.trim().length)}`
    : text;
}

/**
 * Copy text to the clipboard, and show this on the button that copied it.
 *
 * @param v - The state of the button. `v.copied` becomes true after the copy.
 * @param app - The app, which shows the screen again.
 * @param text - The text to copy.
 * @returns A promise that resolves after the copy. If the copy fails, the
 *   promise also resolves, and `v.copied` does not change.
 */
export const copyText = (
  v: {copied?: boolean},
  app: {requestUpdate(): void},
  text: string
): Promise<void> =>
  navigator.clipboard.writeText(text).then(
    () => {
      v.copied = true;
      app.requestUpdate();
    },
    () => {}
  );

/** The person who made an item and the time, as the byline shows them. */
export type ByWhom = {
  by?: string | null;
  byName?: string | null;
  byIsUsername?: boolean;
  at?: number | null;
};

/**
 * Make a byline, for example "Added by Asha, 7 Dec".
 *
 * A name that the server supplied gets the Username tag, because the server
 * can change that name (review C.3.8).
 *
 * @param verb - The first word, for example "Added".
 * @param e - The person and the time.
 * @param me - The ID of the user, or `null`.
 * @returns The byline.
 */
export const byLine = (
  verb: string,
  e: ByWhom,
  me: string | null
): TemplateResult => {
  const other = e.by !== me;
  return html`${verb} ${other ? (e.byName ?? 'someone') : 'you'}${e.at ? `, ${day(e.at)}` : ''}${other && e.byIsUsername ? html` <span class="tag">Username</span>` : nothing}`;
};

/**
 * Find the fields that the save of a sheet changes.
 *
 * The function compares the fields with the values that the sheet opened with.
 * No note and "" are the same (review C.2.12).
 *
 * @param fields - The fields to save.
 * @param was - The values that the sheet opened with.
 * @returns The fields that have a different value.
 */
export const changedFields = <V>(
  fields: Record<string, V>,
  was: Readonly<Record<string, unknown>>
): Record<string, V> =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([k, x]) =>
        JSON.stringify(x) !==
        JSON.stringify(was[k] ?? (k === 'note' ? '' : undefined))
    )
  );

/**
 * Make the note under a form that needs the server, when the app is offline.
 *
 * For example: "You are offline. You must have a connection to import. …".
 *
 * @param app - The app, which knows if it is online.
 * @param needs - What the form does, for example "import".
 * @returns The note, or `nothing` if the app is online.
 */
export const offline = (
  app: {online: boolean},
  needs: string
): TemplateResult | typeof nothing =>
  app.online
    ? nothing
    : html`<p class="help">You are offline. You must have a connection to ${needs}. Try again when you are back.</p>`;

/**
 * Make the error message of a form.
 *
 * @param message - The error message, or "" if there is no error.
 * @returns The error message, or `nothing` if there is no message.
 */
export const error = (message: string): TemplateResult | typeof nothing =>
  message ? html`<p class="error" role="alert">${message}</p>` : nothing;
