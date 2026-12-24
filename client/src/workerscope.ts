// A dedicated worker's global scope, typed as the worker sees it: the DOM types give `self` a window's postMessage.

/** The parts of a dedicated worker's global scope that ironbank's workers use. */
export type WorkerScope = {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(
    type: 'message',
    listener: (e: MessageEvent) => void | Promise<void>
  ): void;
};

/**
 * Tell if the global scope is a dedicated worker's.
 *
 * @param g - The global scope.
 * @returns True if it has a worker's postMessage and importScripts.
 */
function isWorkerScope(g: object): g is WorkerScope {
  return 'postMessage' in g && 'importScripts' in g;
}

/**
 * Get this worker's global scope.
 *
 * @returns The scope.
 * @throws Error if this script is not running as a dedicated worker.
 */
export function workerScope(): WorkerScope {
  const g: object = globalThis;
  if (!isWorkerScope(g)) throw new Error('not a worker');
  return g;
}
