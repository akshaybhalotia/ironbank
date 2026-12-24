// SHA-256 as hex: the service worker checks each file against its version's list, and the page checks a version's
// service worker against the published releases (README, "Checking the app's updates").
export async function sha256hex(
  data: ArrayBuffer | Uint8Array<ArrayBuffer>
): Promise<string> {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
    b => b.toString(16).padStart(2, '0')
  ).join('');
}
