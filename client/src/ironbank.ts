// The page's side of the engine: calls go to this tab's database worker (worker.ts), which answers them or passes
// them to the leading tab. The screens use `ironbank`.

import type {EngineEvent} from './engine.ts';

let worker = start();
const waiting = new Map<
  string,
  {resolve: (v: any) => void; reject: (e: Error) => void}
>();
const listeners = new Set<(e: EngineEvent) => void>();

export class EngineError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

function start(): Worker {
  const w = new Worker('/assets/worker.js', {type: 'module'});
  w.onmessage = ({data}) => {
    if (data.event) for (const l of listeners) l(data.event);
    const c = data.id && waiting.get(data.id);
    if (!c) return;
    waiting.delete(data.id);
    if (data.error)
      c.reject(new EngineError(data.error.message, data.error.code));
    else c.resolve(data.result);
  };
  return w;
}

export const ironbank = {
  call<T = any>(method: string, ...args: unknown[]): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      waiting.set(id, {resolve, reject});
      worker.postMessage({id, method, args});
    });
  },
  on(listener: (e: EngineEvent) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

// Live updates run while the app is visible.
const report = () =>
  void ironbank.call('visible', document.visibilityState === 'visible');
document.addEventListener('visibilitychange', report);
report();

// Safari keeps a page you leave in its back-forward cache, frozen, with its worker: a frozen worker that leads would
// keep every new page waiting at the logo. So a cached page's worker stops, and a new one starts if it comes back.
addEventListener('pagehide', e => {
  if (!e.persisted) return;
  worker.terminate();
  for (const c of waiting.values())
    c.reject(
      new EngineError(
        'The page was left before this finished. Try again.',
        'interrupted'
      )
    );
  waiting.clear();
});
addEventListener('pageshow', e => {
  if (!e.persisted) return;
  worker = start();
  report();
});
