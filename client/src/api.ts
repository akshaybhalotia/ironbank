// Talking to the server: JSON over fetch. The fetch is injectable, so tests can stand between the engine and a real
// server and tamper with what it says.

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Json = Record<string, any>;

export class ApiError extends Error {
  status: number;
  code: string;
  data: Json;
  constructor(status: number, code: string, data: Json = {}) {
    super(data.message || code);
    this.status = status;
    this.code = code;
    this.data = data;
  }
  // Signed out or revoked: about the session, not the request.
  get endsSession(): boolean {
    return this.code === "not_signed_in" || this.code === "device_revoked";
  }
}

async function failure(res: Response): Promise<ApiError> {
  const data = await res.json().catch(() => ({}));
  return new ApiError(res.status, data.error || "server_error", data);
}

export class Api {
  private csrf = "";
  private queue: Promise<unknown> = Promise.resolve();
  private fetchFn: Fetch;
  private base: string;

  constructor(fetchFn: Fetch, base = "") {
    this.fetchFn = fetchFn;
    this.base = base;
  }

  async request(method: string, path: string, body?: Json): Promise<Json> {
    if (this.csrf) return this.send(method, path, body);
    // No token yet: one request at a time until a response brings one. Sent together, cookie-less requests each get
    // their own CSRF cookie, and the token kept could belong to a different one than the browser kept.
    const turn = this.queue.then(async () => {
      if (method !== "GET" && !this.csrf) await this.send("GET", "setup");
      return this.send(method, path, body);
    });
    this.queue = turn.catch(() => {});
    return turn;
  }

  private async send(method: string, path: string, body?: Json): Promise<Json> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/v1/${path}`, {
        method,
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", ...(method === "GET" ? {} : { "X-CSRFToken": this.csrf }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, "offline");
    }
    this.csrf = res.headers.get("X-CSRFToken") || this.csrf;
    if (!res.ok) throw await failure(res);
    return res.json().catch(() => ({}));
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body: Json = {}) => this.request("POST", path, body);

  // Server-Sent Events, read from a fetch stream (works in workers and in Node). Calls `onEvent` until aborted.
  async events(signal: AbortSignal, onEvent: (event: string, data: Json) => void): Promise<void> {
    const res = await this.fetchFn(`${this.base}/api/v1/stream`, { credentials: "same-origin", signal });
    if (!res.ok || !res.body) throw await failure(res);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event && data) onEvent(event, JSON.parse(data));
      }
    }
  }
}
