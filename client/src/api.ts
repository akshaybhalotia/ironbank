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
}

export class Api {
  private csrf = "";
  private fetchFn: Fetch;
  readonly base: string;

  constructor(fetchFn: Fetch, base = "") {
    this.fetchFn = fetchFn;
    this.base = base;
  }

  async request(method: string, path: string, body?: Json): Promise<Json> {
    if (method !== "GET" && !this.csrf) await this.request("GET", "setup");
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
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || "server_error", data);
    return data;
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body: Json = {}) => this.request("POST", path, body);

  // Server-Sent Events, read from a fetch stream (works in workers and in Node). Calls `onEvent` until aborted.
  async events(signal: AbortSignal, onEvent: (event: string, data: Json) => void): Promise<void> {
    const res = await this.fetchFn(`${this.base}/api/v1/stream`, { credentials: "same-origin", signal });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(res.status, data.error || "server_error", data);
    }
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
