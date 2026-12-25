// The SHA-256 function, with the result as hex. The service worker compares
// each file with the list of its version. The page compares the service worker
// of a version with the published releases (README, "Checking the app's
// updates").

/**
 * Calculate the SHA-256 hash of some bytes.
 *
 * @param data - The bytes.
 * @returns The hash, as hex.
 */
export async function sha256hex(
  data: ArrayBuffer | Uint8Array<ArrayBuffer>
): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
    b => b.toString(16).padStart(2, '0')
  ).join('');
}
