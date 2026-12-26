// The side of the engine that is in the page. Calls go to the database worker
// of this tab (worker.ts). The worker answers them, or sends them to the
// leading tab. The screens use `tallybound`.

import type {Engine, EngineEvent, Status} from './engine.ts';

/** The public methods of the engine, by name: what a page can call. */
type Methods = {
  [
    K in keyof Engine as Engine[K] extends (...args: never[]) => unknown
      ? K
      : never
  ]: Engine[K];
};

/**
 * The arguments and the answer of each call: of a method of the engine, or of
 * the worker itself.
 */
type Calls = {
  [K in keyof Methods]: Methods[K] extends (...args: infer A) => infer R
    ? {args: A; result: Awaited<R>}
    : never;
} & {
  status: {args: []; result: Status};
  visible: {args: [visible: boolean]; result: void};
};

/** What a call answers when it settles, for example `Result<'accounts'>`. */
export type Result<K extends keyof Calls> = Calls[K]['result'];

/** A message from the worker: the answer to a call, an event, or both. */
type WorkerMessage = {
  id?: string;
  result?: unknown;
  error?: {message: string; code?: string};
  event?: EngineEvent;
};

/**
 * A call that waits for its answer. The worker gives the answer in the result
 * type of the call.
 */
type Waiting = {
  resolve(v: unknown): void;
  reject(e: Error): void;
};

let worker = start();
const waiting = new Map<string, Waiting>();
const listeners = new Set<(e: EngineEvent) => void>();

/** An error from the engine, with its error code if it has one. */
export class EngineError extends Error {
  code?: string;
  /**
   * Make the error.
   *
   * @param message - The error message.
   * @param code - The error code, if there is one.
   */
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Start the database worker of this tab and listen to its messages.
 *
 * @returns The worker.
 */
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

/** The engine, as the screens use it. */
export const tallybound = {
  /**
   * Call a method of the engine in the worker.
   *
   * @param method - The name of the method.
   * @param args - The arguments.
   * @returns The answer of the method. The promise rejects with an EngineError
   *   if the call does not succeed.
   */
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
  /**
   * Listen to the events of the engine.
   *
   * @param listener - The function that gets each event.
   * @returns A function that stops the listener.
   */
  on(listener: (e: EngineEvent) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/**
 * Tell the worker if the page is visible.
 *
 * Live updates run while the app is visible.
 */
const report = () =>
  void tallybound.call('visible', document.visibilityState === 'visible');
document.addEventListener('visibilitychange', report);
report();

// When you go away from a page, Safari keeps it frozen in its back-forward
// cache, with its worker. If a frozen worker leads, each new page waits at the
// logo. Thus the worker of a page in the cache stops. If the page comes back, a
// new worker starts.
addEventListener('pagehide', e => {
  if (!e.persisted) return;
  worker.terminate();
  for (const c of waiting.values())
    c.reject(
      new EngineError(
        'You left the page before this was complete. Try again.',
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
