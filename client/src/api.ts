// Talking to the server: JSON over fetch. The fetch is injectable, so tests can stand between the engine and a real
// server and tamper with what it says.

import {isRec} from './check.ts';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
// A request with no answer by then counts as offline, so a stalled connection can't hold the app's buttons for good.
export const WAIT_MS = 30_000;
// A JSON object from the server, its values not yet read: read them with check.ts.
export type Json = Record<string, unknown>;

export class ApiError extends Error {
  status: number;
  code: string;
  data: Json;
  constructor(status: number, code: string, data: Json = {}) {
    super(
      typeof data.message === 'string' && data.message ? data.message : code
    );
    this.status = status;
    this.code = code;
    this.data = data;
  }
  // Signed out or revoked: about the session, not the request.
  get endsSession(): boolean {
    return this.code === 'not_signed_in' || this.code === 'device_revoked';
  }
}

/**
 * Read the error code from a failed request's answer.
 *
 * @param data - The answer.
 * @returns Its error code, or server_error if it has none.
 */
function errorCode(data: Json): string {
  return typeof data.error === 'string' && data.error
    ? data.error
    : 'server_error';
}

async function failure(res: Response): Promise<ApiError> {
  const got: unknown = await res.json().catch(() => ({}));
  const data = isRec(got) ? got : {};
  return new ApiError(res.status, errorCode(data), data);
}

export class Api {
  private csrf = '';
  private queue: Promise<unknown> = Promise.resolve();
  private fetchFn: Fetch;
  private base: string;

  private wait: number;

  constructor(fetchFn: Fetch, base = '', wait = WAIT_MS) {
    this.fetchFn = fetchFn;
    this.wait = wait;
    this.base = base;
  }

  async request(method: string, path: string, body?: Json): Promise<Json> {
    if (this.csrf) return this.send(method, path, body);
    // No token yet: one request at a time until a response brings one. Sent together, cookie-less requests each get
    // their own CSRF cookie, and the token kept could belong to a different one than the browser kept.
    const turn = this.queue.then(async () => {
      if (method !== 'GET' && !this.csrf) await this.send('GET', 'setup');
      return this.send(method, path, body);
    });
    this.queue = turn.catch(() => {});
    return turn;
  }

  private async send(method: string, path: string, body?: Json): Promise<Json> {
    let res: Response;
    let text: string;
    try {
      res = await this.fetchFn(`${this.base}/api/v1/${path}`, {
        method,
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(method === 'GET' ? {} : {'X-CSRFToken': this.csrf}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.wait), // the answer's body too
      });
      text = await res.text();
    } catch {
      throw new ApiError(0, 'offline');
    }
    this.csrf = res.headers.get('X-CSRFToken') || this.csrf;
    let got: unknown;
    try {
      got = JSON.parse(text);
    } catch {
      got = {};
    }
    const data = isRec(got) ? got : {};
    if (!res.ok) throw new ApiError(res.status, errorCode(data), data);
    return data;
  }

  // A file as the raw body, its details in headers (a snapshot).
  async upload(
    path: string,
    bytes: Uint8Array,
    headers: Record<string, string>
  ): Promise<Json> {
    if (!this.csrf) await this.request('GET', 'setup');
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/v1/${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRFToken': this.csrf,
          ...headers,
        },
        body:
          bytes.buffer instanceof ArrayBuffer
            ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
            : new Uint8Array(bytes),
      });
    } catch {
      throw new ApiError(0, 'offline');
    }
    if (!res.ok) throw await failure(res);
    const got: unknown = await res.json().catch(() => ({}));
    return isRec(got) ? got : {};
  }

  // A file's bytes, read as they come, so `progress` can say how much.
  async download(
    path: string,
    progress: (got: number) => void = () => {}
  ): Promise<Uint8Array> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/v1/${path}`, {
        credentials: 'same-origin',
      });
    } catch {
      throw new ApiError(0, 'offline');
    }
    if (!res.ok || !res.body)
      throw new ApiError(
        res.status,
        res.status === 404 ? 'not_found' : 'server_error'
      );
    const parts: Uint8Array[] = [];
    let got = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        progress(got);
      }
    } catch {
      throw new ApiError(0, 'offline');
    }
    const out = new Uint8Array(got);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body: Json = {}) => this.request('POST', path, body);

  // Server-Sent Events, read from a fetch stream (works in workers and in Node). Calls `onEvent` until aborted.
  async events(
    signal: AbortSignal,
    onEvent: (event: string, data: Json) => void
  ): Promise<void> {
    const res = await this.fetchFn(`${this.base}/api/v1/stream`, {
      credentials: 'same-origin',
      signal,
    });
    if (!res.ok || !res.body) throw await failure(res);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return;
      buffer += value;
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event && data) {
          const got: unknown = JSON.parse(data);
          onEvent(event, isRec(got) ? got : {});
        }
      }
    }
  }
}
