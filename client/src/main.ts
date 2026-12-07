// The page's side of the engine: calls go to this tab's database worker (worker.ts), which answers them or passes
// them to the leading tab. The screens (build step 1c-2) use `ironbank`.

import type { EngineEvent } from "./engine.ts";

const worker = new Worker("/assets/worker.js", { type: "module" });
const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const listeners = new Set<(e: EngineEvent) => void>();

export class EngineError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

worker.onmessage = ({ data }) => {
  if (data.event) for (const l of listeners) l(data.event);
  const w = data.id && waiting.get(data.id);
  if (!w) return;
  waiting.delete(data.id);
  if (data.error) w.reject(new EngineError(data.error.message, data.error.code));
  else w.resolve(data.result);
};

export const ironbank = {
  call<T = any>(method: string, ...args: unknown[]): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, method, args });
    });
  },
  on(listener: (e: EngineEvent) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

// Live updates run while the app is visible.
const report = () => void ironbank.call("visible", document.visibilityState === "visible");
document.addEventListener("visibilitychange", report);
report();

// Until the screens exist, the browser tests reach the engine here.
Object.assign(globalThis, { ironbank });
