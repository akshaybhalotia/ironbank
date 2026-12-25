// The global scope of a dedicated worker, with the types that the worker sees.
// The DOM types give `self` the postMessage of a window.

/** The parts of the global scope of a dedicated worker that ironbank uses. */
export type WorkerScope = {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(
    type: 'message',
    listener: (e: MessageEvent) => void | Promise<void>
  ): void;
};

/**
 * Tell if the global scope is the scope of a dedicated worker.
 *
 * @param g - The global scope.
 * @returns True if it has the postMessage and importScripts of a worker.
 */
function isWorkerScope(g: object): g is WorkerScope {
  return 'postMessage' in g && 'importScripts' in g;
}

/**
 * Get the global scope of this worker.
 *
 * @returns The scope.
 * @throws Error if this script does not run as a dedicated worker.
 */
export function workerScope(): WorkerScope {
  const g: object = globalThis;
  if (!isWorkerScope(g)) throw new Error('not a worker');
  return g;
}
