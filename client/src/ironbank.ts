// The page's side of the engine: calls go to this tab's database worker (worker.ts), which answers them or passes
// them to the leading tab. The screens use `ironbank`.

import type {Engine, EngineEvent, Status} from './engine.ts';

/** The engine's public methods, by name: what a page may call. */
type Methods = {
  [
    K in keyof Engine as Engine[K] extends (...args: never[]) => unknown
      ? K
      : never
  ]: Engine[K];
};

/** Each call's arguments and answer: an engine method's, or the worker's own. */
type Calls = {
  [K in keyof Methods]: Methods[K] extends (...args: infer A) => infer R
    ? {args: A; result: Awaited<R>}
    : never;
} & {
  status: {args: []; result: Status};
  visible: {args: [visible: boolean]; result: void};
};

/** What a call answers, once it settles: for example `Result<'accounts'>`. */
export type Result<K extends keyof Calls> = Calls[K]['result'];

/** A message from the worker: a call's answer, an engine event, or both. */
type WorkerMessage = {
  id?: string;
  result?: unknown;
  error?: {message: string; code?: string};
  event?: EngineEvent;
};

/** A call that waits for its answer, which the worker gives in the call's own result type. */
type Waiting = {
  resolve(v: unknown): void;
  reject(e: Error): void;
};

let worker = start();
const waiting = new Map<string, Waiting>();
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
  w.addEventListener('message', ({data}: MessageEvent<WorkerMessage>) => {
    if (data.event) for (const l of listeners) l(data.event);
    if (!data.id) return;
    const c = waiting.get(data.id);
    if (!c) return;
    waiting.delete(data.id);
    if (data.error)
      c.reject(new EngineError(data.error.message, data.error.code));
    else c.resolve(data.result);
  });
  return w;
}

export const ironbank = {
  call: <K extends keyof Calls>(
    method: K,
    ...args: Calls[K]['args']
  ): Promise<Calls[K]['result']> => {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      waiting.set(id, {resolve, reject});
      worker.postMessage({id, method, args}, []);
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
