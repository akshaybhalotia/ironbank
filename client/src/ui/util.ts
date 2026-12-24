// What the screens share: calling the engine, a few per-device conveniences, and wording helpers.
import {html, nothing, type TemplateResult} from 'lit';
import {ironbank} from '../ironbank.ts';
import {day, sentence} from './words.ts';

export {day, sentence} from './words.ts';
export const call = ironbank.call;

/**
 * Make a reader for one screen's own state, which lasts while the path stays the same (as `app.view` does).
 *
 * @param make - Makes the state for a new path.
 * @returns A function that gives the state for the app's open path.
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

// A screen's load, run once each time the screens reload (app.generation). Each load handles its own failure.
export function loadOnce(
  v: {loaded?: number},
  app: {generation: number},
  load: () => void
): void {
  if (v.loaded === app.generation) return;
  v.loaded = app.generation;
  load();
}

// Asks the engine again when the key or the app's generation changes, then redraws with the answer; a failure is the
// page's error, unless quiet. The screens' "load when the key changes" (review C.1.6).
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

// Saved per device, for convenience only: the app works without them (private windows, cleared storage).
export const saved = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`ironbank.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(`ironbank.${key}`);
      else localStorage.setItem(`ironbank.${key}`, value);
    } catch {
      // not kept
    }
  },
};

// "phone", "tablet" or "laptop", for "Name for this phone" and the like.
export function deviceWord(): string {
  const ua = navigator.userAgent;
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  return /iPhone|Android|Mobile/i.test(ua) ? 'phone' : 'laptop';
}

// A first name for this device, which its owner can change: "Phone", or "Laptop (Firefox)".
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

// Shows or hides the password typed into the field beside it (v.show).
export const showToggle = (
  v: {show?: boolean},
  app: {requestUpdate(): void}
): TemplateResult =>
  html`<button type="button" class="link" @click=${() => {
    v.show = !v.show;
    app.requestUpdate();
  }}>${v.show ? 'Hide' : 'Show'}</button>`;

// The first place text contains what was searched for, marked; the text as it is otherwise.
export function marked(text: string, q: string): TemplateResult | string {
  const i = text.toLowerCase().indexOf(q.trim().toLowerCase());
  return q.trim() && i >= 0
    ? html`${text.slice(0, i)}<mark>${text.slice(i, i + q.trim().length)}</mark>${text.slice(i + q.trim().length)}`
    : text;
}

// Copies text, and says so on the button that did it (v.copied).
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

// Under a form that needs the server: "You're offline. Accounts need a connection: …". needs: the subject and its verb.
/** Who made something and when, as a byline words it. */
export type ByWhom = {
  by?: string | null;
  byName?: string | null;
  byIsUsername?: boolean;
  at?: number | null;
};

// "Added by Asha, 7 Dec", with the Username tag on a name the server supplied, which it could swap (review C.3.8).
export const byLine = (
  verb: string,
  e: ByWhom,
  me: string | null
): TemplateResult => {
  const other = e.by !== me;
  return html`${verb} ${other ? (e.byName ?? 'someone') : 'you'}${e.at ? `, ${day(e.at)}` : ''}${other && e.byIsUsername ? html` <span class="tag">Username</span>` : nothing}`;
};

// The fields a sheet's save changes, against what it opened with; no note and "" are alike (review C.2.12).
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

export const offline = (
  app: {online: boolean},
  needs: string
): TemplateResult | typeof nothing =>
  app.online
    ? nothing
    : html`<p class="help">You're offline. ${needs} a connection: try again when you're back.</p>`;

export const error = (message: string): TemplateResult | typeof nothing =>
  message ? html`<p class="error" role="alert">${message}</p>` : nothing;
